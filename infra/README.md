# IXITEK infrastructure as code (Terraform)

Everything the AWS deployment of IXITEK (`aws.ixitek.com`) runs on, described in
code, reviewed in pull requests and checked by CI:

| File | What it manages |
|---|---|
| `bootstrap/` | The S3 bucket that stores Terraform state (run once per account) |
| `terraform/network.tf` | App server and database firewalls (security groups) |
| `terraform/compute.tf` | EC2 app server, Elastic IP, IAM role (Session Manager + backups), first-boot script |
| `terraform/database.tf` | RDS MySQL/MariaDB with deletion protection, automated snapshots, storage autoscaling |
| `terraform/backups.tf` | Private, versioned, TLS-only S3 bucket for off-site backups with lifecycle tiering |
| `terraform/alarms.tf` | SNS email alerts, CloudWatch alarms (auto-recover, auto-reboot, CPU, credits, DB storage/memory), monthly AWS Budget |
| `terraform/github-oidc.tf` | Keyless GitHub Actions → AWS login (OIDC) with a read-only `terraform plan` role |
| `scripts/discover.sh` | **Read-only** scan of your account → `terraform.tfvars` + `imports.tf` to adopt what already runs |
| `scripts/install-backup-sync.sh` | Daily systemd timer: server backups + uploads → S3 |

```
                         ┌──────────── AWS account (ap-south-1) ────────────┐
 visitors ── HTTPS ──▶   │  Elastic IP ─▶ EC2 (Amazon Linux 2023)           │
                         │                 nginx ─▶ blue :5001 / green :5002 │──▶ RDS MySQL (private)
 GitHub Actions ─ OIDC ─▶│  read-only plan role         │ Docker containers   │
 self-hosted runner ◀────│──────────────────────────────┘                     │
                         │  S3 backups ◀─ daily sync     CloudWatch ─▶ SNS ─▶ email
                         │  S3 Terraform state            AWS Budget ─▶ email │
                         └───────────────────────────────────────────────────┘
```

## Safety rules built into the code

- `prevent_destroy` on the server, Elastic IP, database and both buckets: a plan
  that would delete or **replace** them fails instead of running.
- RDS `deletion_protection = true`, a final snapshot on delete, and changes wait
  for the maintenance window unless `db_apply_immediately = true`.
- The adopted database keeps its password. Terraform ignores `password` and
  never turns on Secrets Manager rotation for it (the app's `.env` holds it).
- AMI, first-boot script and key pair are ignored after creation, so a new
  Amazon Linux release never forces a server rebuild.
- No AWS keys anywhere: the server uses an IAM role, CI uses OIDC.
- The server can add backups to S3 but cannot delete them.
- CI fails a plan that would destroy anything (see `.github/workflows/infra.yml`).

## Adopting the server that already runs (one time)

The production server, its IP and its database were created by hand. Terraform
must **import** them; otherwise it would try to create a second copy.

You need: an AWS login with admin rights, and Terraform ≥ 1.11. The easiest
place is **AWS CloudShell** (it already has the AWS CLI and your login):

```bash
# In CloudShell — install Terraform once
sudo dnf install -y dnf-plugins-core
sudo dnf config-manager --add-repo https://rpm.releases.hashicorp.com/AmazonLinux/hashicorp.repo
sudo dnf install -y terraform
git clone https://github.com/tharunn08/ixitek.git && cd ixitek/infra
```

1. **State bucket** (once per account):
   ```bash
   cd bootstrap
   terraform init
   terraform apply -var "state_bucket_name=ixitek-tfstate-$(aws sts get-caller-identity --query Account --output text)"
   terraform output -raw backend_hcl > ../terraform/backend.hcl
   cd ../terraform
   ```
2. **Discover what runs today** (read-only):
   ```bash
   bash ../scripts/discover.sh --alert-email you@example.com
   ```
   It writes `terraform.tfvars` and `imports.tf` and prints a **READ BEFORE
   APPLYING** list (ports that will be closed, a shared database firewall, a
   public database, a missing Elastic IP…). Decide on each one; edit
   `terraform.tfvars` if you want to keep something.
3. **Plan and read it**:
   ```bash
   terraform init -backend-config=backend.hcl
   terraform plan -out=tfplan
   ```
   Expect `N to import, M to add, K to change, 0 to destroy`.
   - *Adds* are new things: backup bucket, IAM role, alarms, SNS topic, budget, OIDC role.
   - *Changes* on the server/database should only be tags, the IAM profile,
     IMDSv2, firewall rule descriptions and the items from the READ list.
   - If you see `instance_type`, `allocated_storage` or `engine` changing, a
     value in `terraform.tfvars` does not match reality — fix it and plan again.
   - A `prevent_destroy` error means something would be replaced. Do not work
     around it; fix the variable that causes it.
4. **Apply**: `terraform apply tfplan`
5. **Finish**:
   - Click the confirmation link AWS SNS emails to `alert_email`.
   - Delete `imports.tf` (imports are one-time) and commit `.terraform.lock.hcl`.
   - Turn on off-site backups on the server (Session Manager or SSH):
     `sudo bash infra/scripts/install-backup-sync.sh "$(terraform output -raw backup_bucket)"`
6. **Optional — `terraform plan` on every pull request**: add
   `terraform_state_bucket = "<bucket>"` to `terraform.tfvars`, apply, then in
   GitHub → Settings → Secrets and variables → Actions → *Variables* set:
   - `AWS_PLAN_ROLE_ARN` = `terraform output -raw github_plan_role_arn`
   - `AWS_REGION` = `ap-south-1`
   - `TF_STATE_BUCKET` = the state bucket name
   - `TF_TFVARS` = the full contents of `terraform.tfvars`

## Building a brand-new environment

The same code creates everything from scratch (e.g. a staging copy): skip
`discover.sh`, copy `terraform.tfvars.example`, set a different `environment`,
`db_identifier` and `domain_name`, then `plan`/`apply`. The first-boot script
(`templates/bootstrap.sh.tftpl`) installs Docker and nginx with the blue/green
upstream the deploy workflow expects. Remaining manual steps: HTTPS certificate,
GitHub self-hosted runner registration and `/home/ec2-user/ixitek-config/.env`.

## Day-to-day

| Task | Command |
|---|---|
| See drift between code and AWS | `terraform plan` |
| Open Grafana privately | `terraform output -raw grafana_tunnel_command` → run it → http://localhost:3000 |
| Shell on the server without SSH | `aws ssm start-session --target "$(terraform output -raw instance_id)"` |
| Database host for `.env` | `terraform output -raw db_endpoint` |
