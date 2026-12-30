#!/usr/bin/env python3
"""Stands in for the AWS command line. Keeps what exists in $FAKE_AWS/state.json and notes every
call in $FAKE_AWS/calls.jsonl. Never connects to anything."""

import json
import os
import re
import sys
from pathlib import Path

HOME = Path(os.environ["FAKE_AWS"])
args = sys.argv[1:]
with open(HOME / "calls.jsonl", "a") as calls:
    calls.write(json.dumps(args) + "\n")
state_file = HOME / "state.json"
state = json.loads(state_file.read_text())


def option(name):
    return args[args.index(name) + 1] if name in args else None


region = option("--region")
words = [one for one in (args[2:] if args[0] == "--region" else args) if not one.startswith("--")]
what = " ".join(words[:2])
text = " ".join(args)
# Everything is found by its tags, so a wrong tag finds nothing.
tag = re.search(r"Name=tag:(?:Project|Name),Values=(\S+)", text)
owner = re.sub(r"-(nat|machine)$", "", tag.group(1)) if tag else None
found = state["machines"].get(f"{region}/{owner}", {})
kind = {
    "ec2 describe-instances": "instance",
    "ec2 describe-nat-gateways": "nat",
    "ec2 describe-addresses": "address",
    "ec2 describe-vpcs": "vpc",
    "ec2 describe-subnets": "subnet",
    "ec2 describe-route-tables": "table",
    "ec2 describe-security-groups": "group",
}.get(what)


def save():
    state_file.write_text(json.dumps(state))


def drop(identity):
    for one in state["machines"].values():
        for name, value in list(one.items()):
            if value == identity:
                del one[name]
    save()


if what == "sts get-caller-identity":
    print("111122223333")
elif "--group-ids" in args and what == "ec2 describe-security-groups":
    print(0)
elif kind:
    listed = kind in ("nat", "address") and "[0]" not in text
    print(found.get(kind, "" if listed else "None"))
elif what == "ec2 describe-instance-type-offerings":
    print(f"{region}a")
elif what == "ec2 run-instances":
    if "--dry-run" in args:
        sys.exit("An error occurred (DryRunOperation)")
    name = re.search(r"Key=Project,Value=([^}]+)", text).group(1)
    state["machines"].setdefault(f"{region}/{name}", {})["instance"] = "i-new"
    save()
    print("i-new")
elif what == "ec2 terminate-instances":
    drop(option("--instance-ids"))
elif what == "ec2 delete-nat-gateway":
    drop(option("--nat-gateway-id"))
elif what == "ec2 release-address":
    drop(option("--allocation-id"))
elif what == "iam get-role" or what == "s3api head-bucket":
    sys.exit(0 if (option("--role-name") or option("--bucket")) in state["exists"] else 255)
elif what == "s3 ls":
    bucket, _, key = words[2].removeprefix("s3://").partition("/")
    files = {k: v for k, v in state["files"].get(bucket, {}).items() if k.startswith(key)}
    if "--summarize" in args:
        print(f"Total Objects: {len(files)}\n   Total Size: {sum(files.values())}")
    sys.exit(0 if files else 1)
elif what == "ssm start-session":
    # The machine ends, so that tunnel.sh does too.
    drop(option("--target"))
elif what.startswith("ec2 create-") or what == "ec2 allocate-address":
    print(what.removeprefix("ec2 ") + "-new")
