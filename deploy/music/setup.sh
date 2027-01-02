#!/bin/bash
# One-time setup, nothing here is billed by the hour: private bucket, narrow role, and a network whose
# machines have no public address and accept nothing inbound.
# shellcheck source-path=SCRIPTDIR source=common.sh
. "$(dirname "$0")/common.sh"
if ! aws_r s3api head-bucket --bucket "$BUCKET" >/dev/null 2>&1; then
  WHERE=(--create-bucket-configuration "LocationConstraint=$REGION"); [ "$REGION" != us-east-1 ] || WHERE=()
  aws_r s3api create-bucket --bucket "$BUCKET" "${WHERE[@]}" >/dev/null
  aws_r s3api put-bucket-tagging --bucket "$BUCKET" --tagging "TagSet=[{Key=Project,Value=$NAME}]"
fi
aws_r s3api put-public-access-block --bucket "$BUCKET" --public-access-block-configuration BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true
aws_r s3api put-bucket-policy --bucket "$BUCKET" --policy "{\"Version\":\"2012-10-17\",\"Statement\":[{\"Sid\":\"TlsOnly\",\"Effect\":\"Deny\",\"Principal\":\"*\",\"Action\":\"s3:*\",\"Resource\":[\"arn:aws:s3:::$BUCKET\",\"arn:aws:s3:::$BUCKET/*\"],\"Condition\":{\"Bool\":{\"aws:SecureTransport\":\"false\"}}}]}"
if ! aws iam get-role --role-name "$NAME" >/dev/null 2>&1; then
  aws iam create-role --role-name "$NAME" --tags "Key=Project,Value=$NAME" --assume-role-policy-document '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"Service":"ec2.amazonaws.com"},"Action":"sts:AssumeRole"}]}' >/dev/null
  aws iam create-instance-profile --instance-profile-name "$NAME" --tags "Key=Project,Value=$NAME" >/dev/null
  aws iam add-role-to-instance-profile --instance-profile-name "$NAME" --role-name "$NAME"
fi
aws iam put-role-policy --role-name "$NAME" --policy-name machine --policy-document "$(role_policy)"
if [ "$(vpc_id)" = None ]; then
  # one machine subnet in every zone that sells one of the types, so that up.sh can look around
  ZONES="$(aws_r ec2 describe-instance-type-offerings --location-type availability-zone --filters "Name=instance-type,Values=${TYPES// /,}" --query 'InstanceTypeOfferings[].Location' --output text | tr '\t' '\n' | sort -u)"
  [ "$ZONES" ] && [ "$ZONES" != None ] || { echo "$REGION does not sell $TYPES" >&2; exit 1; }
  VPC="$(aws_r ec2 create-vpc --cidr-block 10.78.0.0/16 --tag-specifications "$(tags vpc)" --query Vpc.VpcId --output text)"
  aws_r ec2 wait vpc-available --vpc-ids "$VPC"
  aws_r ec2 modify-vpc-attribute --vpc-id "$VPC" --enable-dns-hostnames
  IGW="$(aws_r ec2 create-internet-gateway --tag-specifications "$(tags internet-gateway)" --query InternetGateway.InternetGatewayId --output text)"
  aws_r ec2 attach-internet-gateway --internet-gateway-id "$IGW" --vpc-id "$VPC"
  OUTER="$(aws_r ec2 create-route-table --vpc-id "$VPC" --tag-specifications "$(tags route-table "$NAME-nat")" --query RouteTable.RouteTableId --output text)"
  INNER="$(aws_r ec2 create-route-table --vpc-id "$VPC" --tag-specifications "$(tags route-table "$NAME-machine")" --query RouteTable.RouteTableId --output text)"
  aws_r ec2 create-route --route-table-id "$OUTER" --destination-cidr-block 0.0.0.0/0 --gateway-id "$IGW" >/dev/null
  subnet() { # <part of the address> <zone> <nat or machine> <route table>
    local one; one="$(aws_r ec2 create-subnet --vpc-id "$VPC" --availability-zone "$2" --cidr-block "10.78.$1.0/24" --tag-specifications "$(tags subnet "$NAME-$3")" --query Subnet.SubnetId --output text)"
    aws_r ec2 associate-route-table --route-table-id "$4" --subnet-id "$one" >/dev/null
  }
  subnet 1 "${ZONES%%$'\n'*}" nat "$OUTER"
  n=10; for zone in $ZONES; do subnet $n "$zone" machine "$INNER"; n=$((n + 1)); done
  # traffic to the bucket stays off the NAT gateway, which is billed per GB
  aws_r ec2 create-vpc-endpoint --vpc-id "$VPC" --service-name "com.amazonaws.$REGION.s3" --route-table-ids "$INNER" --tag-specifications "$(tags vpc-endpoint)" >/dev/null
  SG="$(aws_r ec2 create-security-group --group-name "$NAME" --description 'Music: no inbound, SSM only' --vpc-id "$VPC" --tag-specifications "$(tags security-group)" --query GroupId --output text)"
  # outbound only HTTPS, for SSM and S3
  aws_r ec2 authorize-security-group-egress --group-id "$SG" --ip-permissions 'IpProtocol=tcp,FromPort=443,ToPort=443,IpRanges=[{CidrIp=0.0.0.0/0}]' >/dev/null
  aws_r ec2 revoke-security-group-egress --group-id "$SG" --ip-permissions 'IpProtocol=-1,IpRanges=[{CidrIp=0.0.0.0/0}]' >/dev/null
fi
assert_closed "$(sg_id)"
echo "ready; next: prepare.sh"
