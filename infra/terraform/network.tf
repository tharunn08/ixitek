# ─── VPC & subnets ──────────────────────────────────────────────────────────

data "aws_vpc" "default" {
  count   = var.vpc_id == null ? 1 : 0
  default = true
}

locals {
  vpc_id = var.vpc_id != null ? var.vpc_id : data.aws_vpc.default[0].id
}

data "aws_subnets" "vpc" {
  filter {
    name   = "vpc-id"
    values = [local.vpc_id]
  }
}

locals {
  subnet_id = var.subnet_id != null ? var.subnet_id : sort(data.aws_subnets.vpc.ids)[0]
}

# ─── App server firewall ────────────────────────────────────────────────────
# A public web server must accept HTTP/HTTPS from anywhere and reach the
# internet (GHCR, GitHub, package mirrors, RDS), hence the /0 rules below.
#trivy:ignore:AVD-AWS-0107
#trivy:ignore:AWS-0107
#trivy:ignore:AVD-AWS-0104
#trivy:ignore:AWS-0104
resource "aws_security_group" "web" {
  name        = coalesce(var.web_security_group_name, "${local.name}-web")
  description = "IXITEK app server: web from the internet, SSH only from admin addresses"
  vpc_id      = local.vpc_id

  dynamic "ingress" {
    for_each = toset(var.web_ingress_ports)

    content {
      description = "Web traffic on ${ingress.value}"
      from_port   = ingress.value
      to_port     = ingress.value
      protocol    = "tcp"
      cidr_blocks = ["0.0.0.0/0"]
    }
  }

  dynamic "ingress" {
    for_each = length(var.ssh_ingress_cidrs) > 0 ? [1] : []

    content {
      description = "SSH from admin addresses"
      from_port   = 22
      to_port     = 22
      protocol    = "tcp"
      cidr_blocks = var.ssh_ingress_cidrs
    }
  }

  egress {
    description = "Outbound: GHCR, GitHub runner, OS updates, RDS"
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }

  tags = {
    Name = "${local.name}-web"
  }

  lifecycle {
    # AWS cannot rename a security group or change its description in place;
    # ignoring them lets Terraform adopt the existing group instead of replacing it.
    ignore_changes = [name, description]
  }
}

# ─── Database firewall: MySQL only from the app server ─────────────────────

resource "aws_security_group" "db" {
  name        = "${local.name}-db"
  description = "IXITEK database: MySQL only from the app server security group"
  vpc_id      = local.vpc_id

  ingress {
    description     = "MySQL from the app server"
    from_port       = 3306
    to_port         = 3306
    protocol        = "tcp"
    security_groups = [aws_security_group.web.id]
  }

  tags = {
    Name = "${local.name}-db"
  }

  lifecycle {
    ignore_changes = [name, description]
  }
}
