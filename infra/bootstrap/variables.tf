variable "aws_region" {
  description = "AWS region for the state bucket (same region as the app is simplest)."
  type        = string
  default     = "ap-south-1"
}

variable "state_bucket_name" {
  description = "Globally unique bucket name, e.g. ixitek-tfstate-<account-id>."
  type        = string

  validation {
    condition     = can(regex("^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$", var.state_bucket_name))
    error_message = "Use 3-63 lowercase letters, numbers, dots or hyphens."
  }
}
