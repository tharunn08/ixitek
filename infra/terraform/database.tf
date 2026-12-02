# ─── RDS database ──────────────────────────────────────────────────────────

resource "aws_db_subnet_group" "db" {
  count = var.db_subnet_group_name == null ? 1 : 0

  name        = "${local.name}-db"
  description = "IXITEK database subnets"
  subnet_ids  = data.aws_subnets.vpc.ids
}

resource "aws_db_instance" "main" {
  identifier     = var.db_identifier
  engine         = var.db_engine
  engine_version = var.db_engine_version
  instance_class = var.db_instance_class

  allocated_storage     = var.db_allocated_storage
  max_allocated_storage = var.db_max_allocated_storage
  storage_type          = var.db_storage_type
  storage_encrypted     = var.db_storage_encrypted

  db_name  = var.db_name
  username = var.db_username
  # Only used when Terraform CREATES a database: the master password is
  # generated and kept in AWS Secrets Manager, never in code or state.
  manage_master_user_password = true

  db_subnet_group_name   = var.db_subnet_group_name != null ? var.db_subnet_group_name : aws_db_subnet_group.db[0].name
  vpc_security_group_ids = [aws_security_group.db.id]
  publicly_accessible    = var.db_publicly_accessible
  multi_az               = var.db_multi_az

  backup_retention_period    = var.db_backup_retention_days
  copy_tags_to_snapshot      = true
  auto_minor_version_upgrade = true
  deletion_protection        = true
  skip_final_snapshot        = false
  final_snapshot_identifier  = "${var.db_identifier}-final"
  apply_immediately          = var.db_apply_immediately

  lifecycle {
    prevent_destroy = true
    # The adopted database keeps its current password (the app's .env has it);
    # Terraform must never rotate or move it.
    ignore_changes = [password, manage_master_user_password]
  }
}
