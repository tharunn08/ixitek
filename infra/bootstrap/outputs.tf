output "state_bucket_name" {
  description = "Put this in infra/terraform/backend.hcl as `bucket`."
  value       = aws_s3_bucket.state.bucket
}

output "backend_hcl" {
  description = "Ready-to-paste contents for infra/terraform/backend.hcl."
  value       = <<-EOT
    bucket       = "${aws_s3_bucket.state.bucket}"
    key          = "ixitek/production/terraform.tfstate"
    region       = "${var.aws_region}"
    use_lockfile = true
    encrypt      = true
  EOT
}
