# ─── GitHub Actions → AWS without stored keys (OIDC) ───────────────────────
# Pull requests and main get a short-lived, READ-ONLY role that can run
# `terraform plan`. Applying stays a deliberate human step.

resource "aws_iam_openid_connect_provider" "github" {
  count = var.enable_github_oidc && var.existing_github_oidc_provider_arn == null ? 1 : 0

  url            = "https://token.actions.githubusercontent.com"
  client_id_list = ["sts.amazonaws.com"]
}

locals {
  github_oidc_provider_arn = var.existing_github_oidc_provider_arn != null ? var.existing_github_oidc_provider_arn : (
    length(aws_iam_openid_connect_provider.github) > 0 ? aws_iam_openid_connect_provider.github[0].arn : null
  )
}

data "aws_iam_policy_document" "github_plan_assume" {
  count = var.enable_github_oidc ? 1 : 0

  statement {
    actions = ["sts:AssumeRoleWithWebIdentity"]

    principals {
      type        = "Federated"
      identifiers = [local.github_oidc_provider_arn]
    }

    condition {
      test     = "StringEquals"
      variable = "token.actions.githubusercontent.com:aud"
      values   = ["sts.amazonaws.com"]
    }

    # Only this repository's pull requests and main branch.
    condition {
      test     = "StringLike"
      variable = "token.actions.githubusercontent.com:sub"
      values = [
        "repo:${var.github_repository}:pull_request",
        "repo:${var.github_repository}:ref:refs/heads/main",
      ]
    }
  }
}

resource "aws_iam_role" "github_plan" {
  count = var.enable_github_oidc ? 1 : 0

  name                 = "${local.name}-github-terraform-plan"
  description          = "GitHub Actions: read-only terraform plan for ${var.github_repository}"
  assume_role_policy   = data.aws_iam_policy_document.github_plan_assume[0].json
  max_session_duration = 3600
}

resource "aws_iam_role_policy_attachment" "github_plan_readonly" {
  count = var.enable_github_oidc ? 1 : 0

  role       = aws_iam_role.github_plan[0].name
  policy_arn = "arn:${local.partition}:iam::aws:policy/ReadOnlyAccess"
}

data "aws_iam_policy_document" "github_plan_extra" {
  count = var.enable_github_oidc ? 1 : 0

  # ReadOnlyAccess can read any S3 object — but CI never needs database dumps.
  statement {
    sid       = "NeverReadBackups"
    effect    = "Deny"
    actions   = ["s3:GetObject", "s3:GetObjectVersion"]
    resources = ["${aws_s3_bucket.backups.arn}/*"]
  }

  # `terraform plan` writes and removes a lock file next to the state.
  dynamic "statement" {
    for_each = var.terraform_state_bucket != null ? [1] : []

    content {
      sid       = "StateLockFile"
      actions   = ["s3:PutObject", "s3:DeleteObject"]
      resources = ["arn:${local.partition}:s3:::${var.terraform_state_bucket}/*.tflock"]
    }
  }
}

resource "aws_iam_role_policy" "github_plan_extra" {
  count = var.enable_github_oidc ? 1 : 0

  name   = "state-lock-and-no-backups"
  role   = aws_iam_role.github_plan[0].id
  policy = data.aws_iam_policy_document.github_plan_extra[0].json
}
