output "instance_id" {
  description = "App server instance ID."
  value       = aws_instance.app.id
}

output "public_ip" {
  description = "Public IP the DNS record (aws.ixitek.com) must point to."
  value       = local.public_ip
}

output "db_endpoint" {
  description = "Database hostname for DB_HOST in the app's .env."
  value       = aws_db_instance.main.address
}

output "backup_bucket" {
  description = "Off-site backup bucket (used by install-backup-sync.sh)."
  value       = aws_s3_bucket.backups.bucket
}

output "alerts_topic_arn" {
  description = "SNS topic that emails alarms."
  value       = aws_sns_topic.alerts.arn
}

output "github_plan_role_arn" {
  description = "Set as the GitHub repository variable AWS_PLAN_ROLE_ARN to enable `terraform plan` in CI."
  value       = var.enable_github_oidc ? aws_iam_role.github_plan[0].arn : null
}

output "grafana_tunnel_command" {
  description = "Open Grafana on http://localhost:3000 without exposing it to the internet."
  value       = "aws ssm start-session --region ${local.region} --target ${aws_instance.app.id} --document-name AWS-StartPortForwardingSession --parameters portNumber=3000,localPortNumber=3000"
}
