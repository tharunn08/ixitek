# ─── IAM role for the app server ────────────────────────────────────────────
# - Session Manager: shell + port forwarding (Grafana) without opening SSH.
# - Off-site backups: write-only-ish access to the backup bucket. The server
#   can add and read backups but cannot delete them, so a compromised server
#   cannot wipe the off-site copies (bucket versioning keeps old versions too).

data "aws_iam_policy_document" "ec2_assume" {
  statement {
    actions = ["sts:AssumeRole"]

    principals {
      type        = "Service"
      identifiers = ["ec2.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "app" {
  name               = "${local.name}-app-server"
  description        = "IXITEK app server: Session Manager + off-site backups"
  assume_role_policy = data.aws_iam_policy_document.ec2_assume.json
}

resource "aws_iam_role_policy_attachment" "app_ssm" {
  role       = aws_iam_role.app.name
  policy_arn = "arn:${local.partition}:iam::aws:policy/AmazonSSMManagedInstanceCore"
}

data "aws_iam_policy_document" "app_backups" {
  statement {
    sid       = "ListBackupBucket"
    actions   = ["s3:ListBucket"]
    resources = [aws_s3_bucket.backups.arn]
  }

  statement {
    sid = "PutAndReadBackups"
    actions = [
      "s3:PutObject",
      "s3:GetObject",
      "s3:AbortMultipartUpload",
    ]
    resources = ["${aws_s3_bucket.backups.arn}/*"]
  }
}

resource "aws_iam_role_policy" "app_backups" {
  name   = "offsite-backups"
  role   = aws_iam_role.app.id
  policy = data.aws_iam_policy_document.app_backups.json
}

resource "aws_iam_instance_profile" "app" {
  name = "${local.name}-app-server"
  role = aws_iam_role.app.name
}

# ─── App server ─────────────────────────────────────────────────────────────

data "aws_ssm_parameter" "al2023_ami" {
  count = var.ami_id == null ? 1 : 0
  name  = "/aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-x86_64"
}

resource "aws_instance" "app" {
  ami                    = var.ami_id != null ? var.ami_id : nonsensitive(data.aws_ssm_parameter.al2023_ami[0].value)
  instance_type          = var.instance_type
  subnet_id              = local.subnet_id
  vpc_security_group_ids = [aws_security_group.web.id]
  iam_instance_profile   = aws_iam_instance_profile.app.name
  key_name               = var.key_name
  monitoring             = false

  # First-boot setup for a NEW server only (Docker, nginx blue/green upstream,
  # data folders, off-site backup timer). Ignored for the adopted server.
  user_data = templatefile("${path.module}/templates/bootstrap.sh.tftpl", {
    domain_name        = var.domain_name
    backup_bucket      = aws_s3_bucket.backups.bucket
    backup_sync_script = file("${path.module}/../scripts/install-backup-sync.sh")
  })
  user_data_replace_on_change = false

  metadata_options {
    http_endpoint               = "enabled"
    http_tokens                 = "required" # IMDSv2 only
    http_put_response_hop_limit = 2
  }

  root_block_device {
    volume_size = var.root_volume_size
    volume_type = var.root_volume_type
    encrypted   = var.root_volume_encrypted
  }

  tags = {
    Name = coalesce(var.instance_name, "${local.name}-app")
  }

  lifecycle {
    # Never let a plan delete or replace the production server.
    prevent_destroy = true
    # These only matter when a server is first created.
    ignore_changes = [ami, user_data, user_data_base64, key_name]
  }
}

resource "aws_eip" "app" {
  count = var.create_eip ? 1 : 0

  domain   = "vpc"
  instance = aws_instance.app.id

  tags = {
    Name = "${local.name}-app"
  }

  lifecycle {
    prevent_destroy = true
  }
}

locals {
  public_ip = var.create_eip ? aws_eip.app[0].public_ip : aws_instance.app.public_ip
}
