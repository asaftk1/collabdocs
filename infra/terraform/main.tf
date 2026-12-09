# DRAFT (not an approved decision): one AWS VM that runs the existing docker-compose.yml unchanged.
# Terraform creates only the machine and its firewall. Code and .env are copied by hand afterwards,
# so no secret ever lands in Terraform state.
#
#   terraform init
#   terraform apply -var="my_ip=$(curl -s https://checkip.amazonaws.com)/32"
#   terraform destroy        # when done, to stop paying

terraform {
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.0"
    }
  }
}

variable "region" {
  default = "eu-central-1"
}

variable "my_ip" {
  description = "Your public IP in CIDR form (x.x.x.x/32); only this address may SSH in"
  type        = string
}

variable "public_key_path" {
  default = "~/.ssh/id_ed25519.pub"
}

provider "aws" {
  region = var.region
}

# Latest Ubuntu 24.04 LTS image published by Canonical.
data "aws_ami" "ubuntu" {
  most_recent = true
  owners      = ["099720109477"]
  filter {
    name   = "name"
    values = ["ubuntu/images/hvm-ssd-gp3/ubuntu-noble-24.04-amd64-server-*"]
  }
}

resource "aws_key_pair" "me" {
  key_name   = "collabdocs"
  public_key = file(pathexpand(var.public_key_path))
}

resource "aws_security_group" "collabdocs" {
  name = "collabdocs"

  ingress {
    description = "SSH from my IP only"
    from_port   = 22
    to_port     = 22
    protocol    = "tcp"
    cidr_blocks = [var.my_ip]
  }

  # shortcut: plain HTTP only, add 443 + TLS before real users (open item from Phase 2e)
  ingress {
    description = "nginx"
    from_port   = 80
    to_port     = 80
    protocol    = "tcp"
    cidr_blocks = ["0.0.0.0/0"]
  }

  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }
}

resource "aws_instance" "collabdocs" {
  ami                    = data.aws_ami.ubuntu.id
  instance_type          = "t3.medium" # 2 vCPU / 4 GB: 2 app replicas + Postgres + Redis + Prometheus + Grafana
  key_name               = aws_key_pair.me.key_name
  vpc_security_group_ids = [aws_security_group.collabdocs.id]

  root_block_device {
    volume_size = 30
    volume_type = "gp3"
  }

  # Install Docker Engine + Compose plugin on first boot.
  user_data = <<-EOF
    #!/bin/bash
    curl -fsSL https://get.docker.com | sh
    usermod -aG docker ubuntu
  EOF

  tags = { Name = "collabdocs" }
}

resource "aws_eip" "collabdocs" {
  instance = aws_instance.collabdocs.id
}

output "public_ip" {
  value = aws_eip.collabdocs.public_ip
}

output "ssh" {
  value = "ssh ubuntu@${aws_eip.collabdocs.public_ip}"
}
