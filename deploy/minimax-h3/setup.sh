#!/bin/bash
# One-time setup of one machine, nothing here is billed by the hour: private bucket, narrow role, and a network
# whose machines have no public address and accept nothing inbound.
# shellcheck disable=SC2030,SC2031
IS_SETUP=1
# shellcheck source-path=SCRIPTDIR source=common.sh
. "$(dirname "$0")/common.sh"
assert_licensed
if [ "$KNOWN_REGION" ] && [ "$KNOWN_REGION" != "$REGION" ]; then
  LEFT="$(REGION=$KNOWN_REGION; instance_id; nat_ids)"
  [ "$LEFT" = None ] || { echo "$NAME still has something running in $KNOWN_REGION; run down.sh there first" >&2; exit 1; }
fi
if ! aws_r s3api head-bucket --bucket "$BUCKET" >/dev/null 2>&1; then
  aws_r s3api create-bucket --bucket "$BUCKET" --create-bucket-configuration "LocationConstraint=$REGION" >/dev/null
fi
aws_r s3api put-public-access-block --bucket "$BUCKET" --public-access-block-configuration BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true
aws_r s3api put-bucket-policy --bucket "$BUCKET" --policy "{\"Version\":\"2012-10-17\",\"Statement\":[{\"Sid\":\"TlsOnly\",\"Effect\":\"Deny\",\"Principal\":\"*\",\"Action\":\"s3:*\",\"Resource\":[\"arn:aws:s3:::$BUCKET\",\"arn:aws:s3:::$BUCKET/*\"],\"Condition\":{\"Bool\":{\"aws:SecureTransport\":\"false\"}}}]}"
if ! aws iam get-role --role-name "$NAME" >/dev/null 2>&1; then
  aws iam create-role --role-name "$NAME" --assume-role-policy-document '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"Service":"ec2.amazonaws.com"},"Action":"sts:AssumeRole"}]}' >/dev/null
  aws iam attach-role-policy --role-name "$NAME" --policy-arn arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore
  aws iam create-instance-profile --instance-profile-name "$NAME" >/dev/null
  aws iam add-role-to-instance-profile --instance-profile-name "$NAME" --role-name "$NAME"
fi
aws iam put-role-policy --role-name "$NAME" --policy-name bucket --policy-document "$(role_policy)"
if [ "$(vpc_id)" = None ]; then
  ZONE="${H3_ZONE:-}"; [ "$ZONE" ] || ZONE="$(aws_r ec2 describe-instance-type-offerings --location-type availability-zone --filters "Name=instance-type,Values=$INSTANCE_TYPE" --query 'InstanceTypeOfferings[0].Location' --output text)"
  [ "$ZONE" != None ] || { echo "$REGION does not sell $INSTANCE_TYPE" >&2; exit 1; }
  VPC="$(aws_r ec2 create-vpc --cidr-block 10.77.0.0/16 --tag-specifications "$(tags vpc)" --query Vpc.VpcId --output text)"
  aws_r ec2 wait vpc-available --vpc-ids "$VPC"
  aws_r ec2 modify-vpc-attribute --vpc-id "$VPC" --enable-dns-hostnames
  IGW="$(aws_r ec2 create-internet-gateway --tag-specifications "$(tags internet-gateway)" --query InternetGateway.InternetGatewayId --output text)"
  aws_r ec2 attach-internet-gateway --internet-gateway-id "$IGW" --vpc-id "$VPC"
  for side in nat machine; do
    cidr=10.77.1.0/24; [ $side = nat ] || cidr=10.77.2.0/24
    SUBNET="$(aws_r ec2 create-subnet --vpc-id "$VPC" --availability-zone "$ZONE" --cidr-block $cidr --tag-specifications "ResourceType=subnet,Tags=[{Key=Name,Value=$NAME-$side},{Key=Project,Value=$NAME}]" --query Subnet.SubnetId --output text)"
    TABLE="$(aws_r ec2 create-route-table --vpc-id "$VPC" --tag-specifications "ResourceType=route-table,Tags=[{Key=Name,Value=$NAME-$side},{Key=Project,Value=$NAME}]" --query RouteTable.RouteTableId --output text)"
    aws_r ec2 associate-route-table --route-table-id "$TABLE" --subnet-id "$SUBNET" >/dev/null
    if [ $side = nat ]; then aws_r ec2 create-route --route-table-id "$TABLE" --destination-cidr-block 0.0.0.0/0 --gateway-id "$IGW" >/dev/null; fi
  done
  # traffic to the bucket stays off the NAT gateway, which is billed per GB
  aws_r ec2 create-vpc-endpoint --vpc-id "$VPC" --service-name "com.amazonaws.$REGION.s3" --route-table-ids "$TABLE" --tag-specifications "$(tags vpc-endpoint)" >/dev/null
  aws_r ec2 create-security-group --group-name "$NAME" --description 'H3: no inbound, SSM only' --vpc-id "$VPC" --tag-specifications "$(tags security-group)" >/dev/null
fi
assert_closed "$(sg_id)"
[ "$MACHINE" = pair ] || echo "$REGION" > "$STATE/region"
echo "ready; next: up.sh"
