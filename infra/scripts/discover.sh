#!/usr/bin/env bash
# discover.sh — READ-ONLY. Finds the IXITEK server, database and network in
# your AWS account and writes two files for infra/terraform:
#
#   terraform.tfvars  values that match what is running today
#   imports.tf        import blocks so Terraform ADOPTS those resources
#                     instead of creating new ones
#
# It only calls describe/list/get APIs — nothing in AWS is changed.
# Easiest place to run it: AWS CloudShell (AWS CLI + your login built in).
#
#   cd infra/terraform
#   bash ../scripts/discover.sh --alert-email you@example.com
#
# Options:
#   --region ap-south-1          AWS region (default: $AWS_REGION or ap-south-1)
#   --domain aws.ixitek.com      find the server by the IP this name points to
#   --instance-id i-0abc...      or name the server directly
#   --db-identifier my-db        RDS instance (default: the only one in the region)
#   --alert-email you@x.com      where alarms and budget emails go (required)
#   --force                      overwrite existing terraform.tfvars / imports.tf
set -Eeuo pipefail

REGION="${AWS_REGION:-${AWS_DEFAULT_REGION:-ap-south-1}}"
DOMAIN="aws.ixitek.com"
INSTANCE_ID=""
DB_ID=""
ALERT_EMAIL=""
FORCE=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --region) REGION="$2"; shift 2 ;;
    --domain) DOMAIN="$2"; shift 2 ;;
    --instance-id) INSTANCE_ID="$2"; shift 2 ;;
    --db-identifier) DB_ID="$2"; shift 2 ;;
    --alert-email) ALERT_EMAIL="$2"; shift 2 ;;
    --force) FORCE=1; shift ;;
    -h|--help) sed -n '2,22p' "$0"; exit 0 ;;
    *) echo "Unknown option: $1" >&2; exit 2 ;;
  esac
done

[[ -n "$ALERT_EMAIL" ]] || { echo "--alert-email is required." >&2; exit 2; }
command -v aws >/dev/null || { echo "AWS CLI not found. Run this in AWS CloudShell." >&2; exit 1; }
if [[ $FORCE -eq 0 && ( -e terraform.tfvars || -e imports.tf ) ]]; then
  echo "terraform.tfvars or imports.tf already exists here. Re-run with --force to overwrite." >&2
  exit 1
fi

q() { command aws --region "$REGION" --output text "$@"; }
none() { [[ -z "${1:-}" || "$1" == "None" ]]; }
warn() { WARNINGS+=("$1"); }
WARNINGS=()

echo "Region: $REGION"
ACCOUNT_ID="$(q sts get-caller-identity --query Account)"
echo "Account: $ACCOUNT_ID"

# ── App server ──────────────────────────────────────────────────────────────
if [[ -z "$INSTANCE_ID" ]]; then
  IP="$(getent ahostsv4 "$DOMAIN" | awk 'NR==1 {print $1}')"
  [[ -n "$IP" ]] || { echo "Could not resolve $DOMAIN. Pass --instance-id." >&2; exit 1; }
  echo "$DOMAIN -> $IP"
  INSTANCE_ID="$(q ec2 describe-instances --filters "Name=ip-address,Values=$IP" --query 'Reservations[0].Instances[0].InstanceId')"
  if none "$INSTANCE_ID"; then
    echo "No EC2 instance in $REGION has public IP $IP (wrong region, or a CDN/proxy in front?). Pass --instance-id." >&2
    exit 1
  fi
fi
echo "Instance: $INSTANCE_ID"

IFS=$'\t' read -r INSTANCE_TYPE SUBNET_ID VPC_ID ROOT_DEVICE PROFILE_ARN INSTANCE_NAME < <(
  # shellcheck disable=SC2016 # backticks are JMESPath literals, not shell
  q ec2 describe-instances --instance-ids "$INSTANCE_ID" \
    --query 'Reservations[0].Instances[0].[InstanceType,SubnetId,VpcId,RootDeviceName,IamInstanceProfile.Arn,Tags[?Key==`Name`]|[0].Value]'
)
read -r -a SG_IDS <<<"$(q ec2 describe-instances --instance-ids "$INSTANCE_ID" --query 'Reservations[0].Instances[0].SecurityGroups[].GroupId')"
ROOT_VOLUME_ID="$(q ec2 describe-instances --instance-ids "$INSTANCE_ID" --query "Reservations[0].Instances[0].BlockDeviceMappings[?DeviceName=='$ROOT_DEVICE'].Ebs.VolumeId | [0]")"
IFS=$'\t' read -r ROOT_SIZE ROOT_TYPE ROOT_ENCRYPTED < <(q ec2 describe-volumes --volume-ids "$ROOT_VOLUME_ID" --query 'Volumes[0].[Size,VolumeType,Encrypted]')
EIP_ALLOC="$(q ec2 describe-addresses --filters "Name=instance-id,Values=$INSTANCE_ID" --query 'Addresses[0].AllocationId')"
DEFAULT_VPC="$(q ec2 describe-vpcs --filters Name=is-default,Values=true --query 'Vpcs[0].VpcId')"

if [[ ${#SG_IDS[@]} -gt 1 ]]; then
  warn "The server has ${#SG_IDS[@]} security groups (${SG_IDS[*]}). Terraform keeps ONE (${SG_IDS[0]}); check the plan and merge rules you still need into it."
fi
WEB_SG="${SG_IDS[0]}"
IFS=$'\t' read -r WEB_SG_NAME < <(q ec2 describe-security-groups --group-ids "$WEB_SG" --query 'SecurityGroups[0].GroupName')
# shellcheck disable=SC2016 # backticks are JMESPath literals, not shell
read -r -a SSH_CIDRS <<<"$(q ec2 describe-security-groups --group-ids "$WEB_SG" --query 'SecurityGroups[0].IpPermissions[?FromPort==`22`].IpRanges[].CidrIp')"
read -r -a OPEN_PORTS <<<"$(q ec2 describe-security-groups --group-ids "$WEB_SG" --query 'SecurityGroups[0].IpPermissions[].FromPort')"
for p in "${OPEN_PORTS[@]}"; do
  if [[ "$p" == "None" ]]; then
    warn "Security group $WEB_SG_NAME has an 'all traffic' inbound rule today. Terraform REMOVES it and keeps only 80, 443 and 22."
  elif [[ "$p" != "80" && "$p" != "443" && "$p" != "22" ]]; then
    warn "Security group $WEB_SG_NAME allows port $p today. Terraform only keeps 80, 443 and 22 — the plan will REMOVE port $p (add it to web_ingress_ports if it is still needed)."
  fi
done
if ! none "$PROFILE_ARN"; then
  warn "The server already has an IAM instance profile ($PROFILE_ARN). Terraform swaps it for ${INSTANCE_NAME:-the app}'s new role (Session Manager + backups); copy any other permissions it needs first."
fi
if none "$EIP_ALLOC"; then
  CREATE_EIP=false
  warn "No Elastic IP: the public IP changes if the server is stopped. create_eip=false keeps today's IP. Later, set it true and update the DNS record together."
else
  CREATE_EIP=true
fi

# ── Database ────────────────────────────────────────────────────────────────
if [[ -z "$DB_ID" ]]; then
  read -r -a DBS <<<"$(q rds describe-db-instances --query 'DBInstances[].DBInstanceIdentifier')"
  if [[ ${#DBS[@]} -ne 1 ]]; then
    echo "Found ${#DBS[@]} RDS instances (${DBS[*]:-none}). Pass --db-identifier." >&2
    exit 1
  fi
  DB_ID="${DBS[0]}"
fi
echo "Database: $DB_ID"
IFS=$'\t' read -r DB_ENGINE DB_VERSION DB_CLASS DB_STORAGE DB_MAX_STORAGE DB_STORAGE_TYPE DB_ENCRYPTED DB_SUBNET_GROUP DB_PUBLIC DB_MULTI_AZ DB_USER DB_NAME DB_RETENTION < <(
  q rds describe-db-instances --db-instance-identifier "$DB_ID" \
    --query 'DBInstances[0].[Engine,EngineVersion,DBInstanceClass,AllocatedStorage,MaxAllocatedStorage,StorageType,StorageEncrypted,DBSubnetGroup.DBSubnetGroupName,PubliclyAccessible,MultiAZ,MasterUsername,DBName,BackupRetentionPeriod]'
)
read -r -a DB_SGS <<<"$(q rds describe-db-instances --db-instance-identifier "$DB_ID" --query 'DBInstances[0].VpcSecurityGroups[].VpcSecurityGroupId')"
DB_MAJOR="$(cut -d. -f1,2 <<<"$DB_VERSION")"
none "$DB_MAX_STORAGE" && DB_MAX_STORAGE=0
DB_SG="${DB_SGS[0]:-}"
DB_SG_NAME=""
[[ -n "$DB_SG" ]] && DB_SG_NAME="$(q ec2 describe-security-groups --group-ids "$DB_SG" --query 'SecurityGroups[0].GroupName')"
IMPORT_DB_SG=true
if [[ "$DB_SG_NAME" == "default" || "$DB_SG" == "$WEB_SG" ]]; then
  IMPORT_DB_SG=false
  warn "The database uses security group '$DB_SG_NAME' (shared). Terraform creates a dedicated database group that only lets the app server in; anything else that connects to the database today (e.g. your laptop) will lose access."
elif [[ ${#DB_SGS[@]} -gt 1 ]]; then
  warn "The database has ${#DB_SGS[@]} security groups; Terraform keeps one (${DB_SG})."
fi
if [[ "$DB_PUBLIC" == "True" ]]; then
  warn "The database is publicly accessible today. Terraform turns that off (db_publicly_accessible=false); the app connects inside the VPC. Set it to true in terraform.tfvars if you still need outside access."
fi

# ── GitHub OIDC provider (an account can have only one) ─────────────────────
OIDC_ARN="$(command aws iam list-open-id-connect-providers --output text \
  --query "OpenIDConnectProviderList[?ends_with(Arn, 'token.actions.githubusercontent.com')].Arn | [0]")"

# ── Write terraform.tfvars ─────────────────────────────────────────────────
hcl_list() { local out="" x; for x in "$@"; do out+="\"$x\", "; done; echo "[${out%, }]"; }
bool() { [[ "$1" == "True" || "$1" == "true" ]] && echo true || echo false; }

{
  echo "# Written by scripts/discover.sh on $(date -u +%FT%TZ) from account $ACCOUNT_ID."
  echo "# Matches what is running today. Review, then: terraform plan"
  echo
  echo "aws_region  = \"$REGION\""
  echo "alert_email = \"$ALERT_EMAIL\""
  echo "domain_name = \"$DOMAIN\""
  echo
  echo "# App server"
  [[ "$VPC_ID" != "$DEFAULT_VPC" ]] && echo "vpc_id                  = \"$VPC_ID\""
  echo "instance_type           = \"$INSTANCE_TYPE\""
  none "$INSTANCE_NAME" || echo "instance_name           = \"$INSTANCE_NAME\""
  echo "subnet_id               = \"$SUBNET_ID\""
  echo "web_security_group_name = \"$WEB_SG_NAME\""
  echo "ssh_ingress_cidrs       = $(hcl_list "${SSH_CIDRS[@]}") # [] closes SSH; use Session Manager"
  echo "root_volume_size        = $ROOT_SIZE"
  echo "root_volume_type        = \"$ROOT_TYPE\""
  echo "root_volume_encrypted   = $(bool "$ROOT_ENCRYPTED")"
  echo "create_eip              = $CREATE_EIP"
  echo
  echo "# Database"
  echo "db_identifier            = \"$DB_ID\""
  echo "db_engine                = \"$DB_ENGINE\""
  echo "db_engine_version        = \"$DB_MAJOR\""
  echo "db_instance_class        = \"$DB_CLASS\""
  echo "db_allocated_storage     = $DB_STORAGE"
  echo "db_max_allocated_storage = $DB_MAX_STORAGE"
  echo "db_storage_type          = \"$DB_STORAGE_TYPE\""
  echo "db_storage_encrypted     = $(bool "$DB_ENCRYPTED")"
  echo "db_username              = \"$DB_USER\""
  none "$DB_NAME" || echo "db_name                  = \"$DB_NAME\""
  echo "db_subnet_group_name     = \"$DB_SUBNET_GROUP\""
  echo "db_multi_az              = $(bool "$DB_MULTI_AZ")"
  echo "db_backup_retention_days = $DB_RETENTION"
  echo
  echo "# GitHub Actions plan role"
  none "$OIDC_ARN" || echo "existing_github_oidc_provider_arn = \"$OIDC_ARN\""
  echo "# terraform_state_bucket = \"ixitek-tfstate-$ACCOUNT_ID\""
} >terraform.tfvars

# ── Write imports.tf ───────────────────────────────────────────────────────
{
  echo "# Written by scripts/discover.sh on $(date -u +%FT%TZ)."
  echo "# One-time: Terraform ADOPTS these existing resources on the next apply."
  echo "# Delete this file after the first successful apply."
  echo
  echo "import {"
  echo "  to = aws_instance.app"
  echo "  id = \"$INSTANCE_ID\""
  echo "}"
  echo
  echo "import {"
  echo "  to = aws_security_group.web"
  echo "  id = \"$WEB_SG\""
  echo "}"
  if [[ "$CREATE_EIP" == "true" ]]; then
    echo
    echo "import {"
    echo "  to = aws_eip.app[0]"
    echo "  id = \"$EIP_ALLOC\""
    echo "}"
  fi
  echo
  echo "import {"
  echo "  to = aws_db_instance.main"
  echo "  id = \"$DB_ID\""
  echo "}"
  if [[ "$IMPORT_DB_SG" == "true" && -n "$DB_SG" ]]; then
    echo
    echo "import {"
    echo "  to = aws_security_group.db"
    echo "  id = \"$DB_SG\""
    echo "}"
  fi
} >imports.tf

echo
echo "Wrote terraform.tfvars and imports.tf"
echo
echo "Current security group rules on $WEB_SG_NAME ($WEB_SG):"
# shellcheck disable=SC2016 # backticks are JMESPath literals, not shell
command aws --region "$REGION" ec2 describe-security-groups --group-ids "$WEB_SG" --output table \
  --query 'SecurityGroups[0].IpPermissions[].{Port:FromPort,Proto:IpProtocol,From:join(`,`,IpRanges[].CidrIp)}'

if [[ ${#WARNINGS[@]} -gt 0 ]]; then
  echo
  echo "READ BEFORE APPLYING:"
  for w in "${WARNINGS[@]}"; do echo "  - $w"; done
fi
echo
echo "Next: terraform init -backend-config=backend.hcl && terraform plan -out=tfplan"
echo "The plan must say '... 0 to destroy'. Read every '~ update in-place' line."
