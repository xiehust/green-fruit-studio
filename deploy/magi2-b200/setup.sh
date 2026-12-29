#!/bin/bash
# One-time setup: private bucket, narrow role, security group with no inbound rules,
# then a cheap machine that copies the model from Hugging Face into the bucket.
# shellcheck source-path=SCRIPTDIR source=common.sh
. "$(dirname "$0")/common.sh"
if ! aws_r s3api head-bucket --bucket "$BUCKET" >/dev/null 2>&1; then
  aws_r s3api create-bucket --bucket "$BUCKET" --create-bucket-configuration "LocationConstraint=$REGION" >/dev/null
fi
aws_r s3api put-public-access-block --bucket "$BUCKET" --public-access-block-configuration BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true
aws_r s3api put-bucket-policy --bucket "$BUCKET" --policy "{\"Version\":\"2012-10-17\",\"Statement\":[{\"Sid\":\"TlsOnly\",\"Effect\":\"Deny\",\"Principal\":\"*\",\"Action\":\"s3:*\",\"Resource\":[\"arn:aws:s3:::$BUCKET\",\"arn:aws:s3:::$BUCKET/*\"],\"Condition\":{\"Bool\":{\"aws:SecureTransport\":\"false\"}}}]}"
if ! aws iam get-role --role-name "$NAME-ec2" >/dev/null 2>&1; then
  aws iam create-role --role-name "$NAME-ec2" --assume-role-policy-document '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"Service":"ec2.amazonaws.com"},"Action":"sts:AssumeRole"}]}' >/dev/null
  aws iam attach-role-policy --role-name "$NAME-ec2" --policy-arn arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore
  aws iam create-instance-profile --instance-profile-name "$NAME-ec2" >/dev/null
  aws iam add-role-to-instance-profile --instance-profile-name "$NAME-ec2" --role-name "$NAME-ec2"
  sleep 10
fi
aws iam put-role-policy --role-name "$NAME-ec2" --policy-name bucket --policy-document "{\"Version\":\"2012-10-17\",\"Statement\":[{\"Effect\":\"Allow\",\"Action\":[\"s3:ListBucket\",\"s3:GetBucketLocation\"],\"Resource\":\"arn:aws:s3:::$BUCKET\"},{\"Effect\":\"Allow\",\"Action\":[\"s3:GetObject\",\"s3:PutObject\",\"s3:AbortMultipartUpload\"],\"Resource\":\"arn:aws:s3:::$BUCKET/*\"}]}"
SG="$(sg_id)"
if [ "$SG" = None ]; then
  VPC="$(aws_r ec2 describe-vpcs --filters Name=is-default,Values=true --query 'Vpcs[0].VpcId' --output text)"
  SG="$(aws_r ec2 create-security-group --group-name "$NAME-no-ingress" --description 'MAGI-2: no inbound, SSM only' --vpc-id "$VPC" --query GroupId --output text)"
fi
assert_closed "$SG"
if aws_r s3 ls "s3://$BUCKET/MAGI-2.complete" >/dev/null 2>&1; then echo "model already in s3://$BUCKET"; exit 0; fi
sed -e "s|@BUCKET@|$BUCKET|g" -e "s|@REGION@|$REGION|g" "$HERE/boot-download.sh" > "$STATE/boot-download.sh"
T=m6idn.16xlarge
ID="$(aws_r ec2 run-instances --image-id "$(ami_id)" --instance-type $T --subnet-id "$(subnet_for $T)" --security-group-ids "$SG" --associate-public-ip-address --iam-instance-profile "Name=$NAME-ec2" --metadata-options HttpTokens=required,HttpPutResponseHopLimit=1 --instance-initiated-shutdown-behavior terminate --block-device-mappings 'DeviceName=/dev/sda1,Ebs={VolumeSize=100,VolumeType=gp3,Encrypted=true,DeleteOnTermination=true}' --user-data "file://$STATE/boot-download.sh" --tag-specifications "ResourceType=instance,Tags=[{Key=Name,Value=$NAME-download}]" --query 'Instances[0].InstanceId' --output text)"
echo "downloading on $ID (about 10 minutes)"
for _ in $(seq 120); do aws_r s3 ls "s3://$BUCKET/MAGI-2.complete" >/dev/null 2>&1 && { echo "model ready in s3://$BUCKET"; exit 0; }; sleep 15; done
echo "not finished after 30 minutes; read s3://$BUCKET/download.log or the machine's /var/log/download.log" >&2; exit 1
