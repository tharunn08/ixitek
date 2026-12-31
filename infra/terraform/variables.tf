# ─── General ────────────────────────────────────────────────────────────────

variable "aws_region" {
  description = "AWS region the app runs in (Mumbai = ap-south-1)."
  type        = string
  default     = "ap-south-1"
}

variable "project" {
  description = "Short project name used in resource names."
  type        = string
  default     = "ixitek"
}

variable "environment" {
  description = "Environment name used in resource names and tags."
  type        = string
  default     = "production"
}

variable "github_repository" {
  description = "owner/repo allowed to assume the CI plan role through GitHub OIDC."
  type        = string
  default     = "tharunn08/ixitek"
}

variable "extra_tags" {
  description = "Extra tags added to every resource."
  type        = map(string)
  default     = {}
}

variable "domain_name" {
  description = "Public hostname served by this server (used by nginx on NEW servers)."
  type        = string
  default     = "aws.ixitek.com"
}

# ─── Network ────────────────────────────────────────────────────────────────

variable "vpc_id" {
  description = "VPC to use. null = the account's default VPC."
  type        = string
  default     = null
}

variable "web_security_group_name" {
  description = "Name of the app server security group. Ignored for an imported group (AWS cannot rename one)."
  type        = string
  default     = null
}

variable "web_ingress_ports" {
  description = "TCP ports open to the internet on the app server."
  type        = list(number)
  default     = [80, 443]
}

variable "ssh_ingress_cidrs" {
  description = <<-EOT
    CIDR blocks allowed to SSH (port 22). Use [] to close SSH completely and
    connect with AWS Systems Manager Session Manager instead (recommended).
    No default on purpose: discover.sh copies what the server allows today so
    the first apply cannot lock you out.
  EOT
  type        = list(string)
}

# ─── App server (EC2) ───────────────────────────────────────────────────────

variable "instance_type" {
  description = "EC2 instance type. Must match the running server when adopting it (changing it stops and starts the server)."
  type        = string
}

variable "instance_name" {
  description = "Name tag of the app server. null = <project>-<environment>-app."
  type        = string
  default     = null
}

variable "ami_id" {
  description = "AMI for a NEW server. null = latest Amazon Linux 2023. Ignored for an existing server."
  type        = string
  default     = null
}

variable "subnet_id" {
  description = "Subnet for the app server. null = first subnet of the VPC. Must match when adopting a server."
  type        = string
  default     = null
}

variable "key_name" {
  description = "EC2 key pair for SSH on a NEW server. null = none (use Session Manager). Ignored for an existing server."
  type        = string
  default     = null
}

variable "root_volume_size" {
  description = "Root disk size in GiB. Can grow in place; can never shrink."
  type        = number
}

variable "root_volume_type" {
  description = "Root disk type (gp3 is cheaper and faster than gp2)."
  type        = string
  default     = "gp3"
}

variable "root_volume_encrypted" {
  description = "Encrypt the root disk. Must match when adopting a server (changing it means a new disk)."
  type        = bool
  default     = true
}

variable "create_eip" {
  description = "Give the server a fixed public IP (Elastic IP). Set false if the server has none today, or its public IP — and your DNS — would change."
  type        = bool
  default     = true
}

# ─── Database (RDS) ─────────────────────────────────────────────────────────

variable "db_identifier" {
  description = "RDS instance identifier. Must match when adopting the database."
  type        = string
  default     = "ixitek-production"
}

variable "db_engine" {
  description = "mysql or mariadb (the app is tested on both)."
  type        = string
  default     = "mysql"

  validation {
    condition     = contains(["mysql", "mariadb"], var.db_engine)
    error_message = "db_engine must be mysql or mariadb."
  }
}

variable "db_engine_version" {
  description = "Major version only (e.g. 8.0 or 10.11); minor upgrades are automatic."
  type        = string
  default     = "8.0"
}

variable "db_instance_class" {
  description = "RDS instance class."
  type        = string
  default     = "db.t3.micro"
}

variable "db_allocated_storage" {
  description = "Database storage in GiB."
  type        = number
  default     = 20
}

variable "db_max_allocated_storage" {
  description = "Storage autoscaling ceiling in GiB (0 = autoscaling off)."
  type        = number
  default     = 100
}

variable "db_storage_type" {
  description = "gp2 or gp3."
  type        = string
  default     = "gp3"
}

variable "db_storage_encrypted" {
  description = "Encrypt database storage. Must match when adopting (cannot be changed in place)."
  type        = bool
  default     = true
}

variable "db_username" {
  description = "Master user name. Must match when adopting (cannot be changed)."
  type        = string
  default     = "admin"
}

variable "db_name" {
  description = "Initial database name. null = keep whatever exists."
  type        = string
  default     = null
}

variable "db_subnet_group_name" {
  description = "Existing DB subnet group. null = create one from the VPC's subnets."
  type        = string
  default     = null
}

variable "db_publicly_accessible" {
  description = "Allow connections to the database from the internet. Keep false: the app reaches it inside the VPC."
  type        = bool
  default     = false
}

variable "db_multi_az" {
  description = "Standby copy in a second zone (about double the cost)."
  type        = bool
  default     = false
}

variable "db_backup_retention_days" {
  description = "Days of automated RDS snapshots / point-in-time recovery."
  type        = number
  default     = 7
}

variable "db_apply_immediately" {
  description = "Apply database changes now instead of in the weekly maintenance window."
  type        = bool
  default     = false
}

# ─── Backups (S3) ───────────────────────────────────────────────────────────

variable "backup_bucket_name" {
  description = "Off-site backup bucket. null = <project>-<environment>-backups-<account-id>."
  type        = string
  default     = null
}

variable "backup_retention_days" {
  description = "Delete off-site backup copies after this many days (minimum 60)."
  type        = number
  default     = 180

  validation {
    condition     = var.backup_retention_days >= 60
    error_message = "Keep backups at least 60 days (objects move to Infrequent Access after 30)."
  }
}

# ─── Alerts & cost ─────────────────────────────────────────────────────────

variable "alert_email" {
  description = "Email that receives CloudWatch alarms and budget warnings (confirm the subscription email once)."
  type        = string
}

variable "monthly_budget_usd" {
  description = "Monthly AWS spend that triggers budget emails (80% actual, 100% forecast)."
  type        = number
  default     = 25
}

variable "db_free_storage_alarm_gb" {
  description = "Alarm when free database storage drops below this many GiB."
  type        = number
  default     = 2
}

# ─── GitHub Actions (OIDC, no stored AWS keys) ─────────────────────────────

variable "enable_github_oidc" {
  description = "Create a read-only role GitHub Actions can assume to run `terraform plan`."
  type        = bool
  default     = true
}

variable "existing_github_oidc_provider_arn" {
  description = "ARN of an existing GitHub OIDC provider in this account (an account can have only one)."
  type        = string
  default     = null
}

variable "terraform_state_bucket" {
  description = "State bucket the CI plan role may read and lock (from infra/bootstrap)."
  type        = string
  default     = null
}
