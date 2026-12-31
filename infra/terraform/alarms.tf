# ─── Alerts: SNS email + CloudWatch alarms + AWS Budget ─────────────────────
# These watch the AWS layer (server health, CPU credits, database). The
# Prometheus/Grafana stack in /monitoring watches the app and the websites.

# Not KMS-encrypted on purpose: CloudWatch cannot publish to a topic encrypted
# with the AWS-managed aws/sns key, and alert text holds no secrets.
#trivy:ignore:AVD-AWS-0095
#trivy:ignore:AWS-0095
#trivy:ignore:AVD-AWS-0136
#trivy:ignore:AWS-0136
resource "aws_sns_topic" "alerts" {
  name = "${local.name}-alerts"
}

resource "aws_sns_topic_subscription" "alerts_email" {
  topic_arn = aws_sns_topic.alerts.arn
  protocol  = "email"
  endpoint  = var.alert_email
}

locals {
  alert_actions = [aws_sns_topic.alerts.arn]
  burstable     = can(regex("^t[0-9]", var.instance_type))
}

# Hardware/host problem on AWS's side → automatically move the server to
# healthy hardware (same IP, same disk) and email.
resource "aws_cloudwatch_metric_alarm" "ec2_system_check" {
  alarm_name          = "${local.name}-ec2-system-check-failed"
  alarm_description   = "AWS host problem; EC2 auto-recovery triggered."
  namespace           = "AWS/EC2"
  metric_name         = "StatusCheckFailed_System"
  statistic           = "Maximum"
  period              = 60
  evaluation_periods  = 2
  threshold           = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  dimensions          = { InstanceId = aws_instance.app.id }
  alarm_actions       = concat(local.alert_actions, ["arn:${local.partition}:automate:${local.region}:ec2:recover"])
  ok_actions          = local.alert_actions
}

# The OS stopped responding (out of memory, kernel panic) → reboot and email.
resource "aws_cloudwatch_metric_alarm" "ec2_instance_check" {
  alarm_name          = "${local.name}-ec2-instance-check-failed"
  alarm_description   = "Server OS not responding; automatic reboot triggered."
  namespace           = "AWS/EC2"
  metric_name         = "StatusCheckFailed_Instance"
  statistic           = "Maximum"
  period              = 60
  evaluation_periods  = 3
  threshold           = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  dimensions          = { InstanceId = aws_instance.app.id }
  alarm_actions       = concat(local.alert_actions, ["arn:${local.partition}:automate:${local.region}:ec2:reboot"])
  ok_actions          = local.alert_actions
}

resource "aws_cloudwatch_metric_alarm" "ec2_cpu_high" {
  alarm_name          = "${local.name}-ec2-cpu-high"
  alarm_description   = "App server CPU above 85% for 15 minutes."
  namespace           = "AWS/EC2"
  metric_name         = "CPUUtilization"
  statistic           = "Average"
  period              = 300
  evaluation_periods  = 3
  threshold           = 85
  comparison_operator = "GreaterThanThreshold"
  dimensions          = { InstanceId = aws_instance.app.id }
  alarm_actions       = local.alert_actions
  ok_actions          = local.alert_actions
}

# t2/t3 servers run on CPU credits; at zero they slow to a crawl.
resource "aws_cloudwatch_metric_alarm" "ec2_cpu_credits_low" {
  count = local.burstable ? 1 : 0

  alarm_name          = "${local.name}-ec2-cpu-credits-low"
  alarm_description   = "CPU credit balance is low; the server will be throttled soon."
  namespace           = "AWS/EC2"
  metric_name         = "CPUCreditBalance"
  statistic           = "Minimum"
  period              = 300
  evaluation_periods  = 2
  threshold           = 20
  comparison_operator = "LessThanThreshold"
  dimensions          = { InstanceId = aws_instance.app.id }
  alarm_actions       = local.alert_actions
  ok_actions          = local.alert_actions
}

resource "aws_cloudwatch_metric_alarm" "rds_cpu_high" {
  alarm_name          = "${local.name}-rds-cpu-high"
  alarm_description   = "Database CPU above 80% for 15 minutes."
  namespace           = "AWS/RDS"
  metric_name         = "CPUUtilization"
  statistic           = "Average"
  period              = 300
  evaluation_periods  = 3
  threshold           = 80
  comparison_operator = "GreaterThanThreshold"
  dimensions          = { DBInstanceIdentifier = aws_db_instance.main.identifier }
  alarm_actions       = local.alert_actions
  ok_actions          = local.alert_actions
}

resource "aws_cloudwatch_metric_alarm" "rds_storage_low" {
  alarm_name          = "${local.name}-rds-storage-low"
  alarm_description   = "Database free storage below ${var.db_free_storage_alarm_gb} GiB."
  namespace           = "AWS/RDS"
  metric_name         = "FreeStorageSpace"
  statistic           = "Minimum"
  period              = 300
  evaluation_periods  = 1
  threshold           = var.db_free_storage_alarm_gb * 1024 * 1024 * 1024
  comparison_operator = "LessThanThreshold"
  dimensions          = { DBInstanceIdentifier = aws_db_instance.main.identifier }
  alarm_actions       = local.alert_actions
  ok_actions          = local.alert_actions
}

resource "aws_cloudwatch_metric_alarm" "rds_memory_low" {
  alarm_name          = "${local.name}-rds-memory-low"
  alarm_description   = "Database freeable memory below 100 MiB for 15 minutes."
  namespace           = "AWS/RDS"
  metric_name         = "FreeableMemory"
  statistic           = "Average"
  period              = 300
  evaluation_periods  = 3
  threshold           = 100 * 1024 * 1024
  comparison_operator = "LessThanThreshold"
  dimensions          = { DBInstanceIdentifier = aws_db_instance.main.identifier }
  alarm_actions       = local.alert_actions
  ok_actions          = local.alert_actions
}

# Whole-account spend guard: email at 80% of the monthly budget (actual)
# and when AWS forecasts the month will exceed it.
resource "aws_budgets_budget" "monthly" {
  name         = "${local.name}-monthly"
  budget_type  = "COST"
  limit_amount = format("%.2f", var.monthly_budget_usd)
  limit_unit   = "USD"
  time_unit    = "MONTHLY"

  notification {
    comparison_operator        = "GREATER_THAN"
    threshold                  = 80
    threshold_type             = "PERCENTAGE"
    notification_type          = "ACTUAL"
    subscriber_email_addresses = [var.alert_email]
  }

  notification {
    comparison_operator        = "GREATER_THAN"
    threshold                  = 100
    threshold_type             = "PERCENTAGE"
    notification_type          = "FORECASTED"
    subscriber_email_addresses = [var.alert_email]
  }
}
