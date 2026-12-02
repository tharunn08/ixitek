terraform {
  required_version = ">= 1.11.0"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
  }

  # Remote state in S3 with native lock files (no DynamoDB table needed).
  # Settings come from backend.hcl:  terraform init -backend-config=backend.hcl
  backend "s3" {}
}
