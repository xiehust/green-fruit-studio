#!/usr/bin/env python3
"""Stands in for the AWS command line. What exists is in $FAKE_AWS/state.json, every call is noted in
$FAKE_AWS/calls.jsonl. Never connects to anything."""

import json
import os
import re
import sys
from pathlib import Path

HOME = Path(os.environ["FAKE_AWS"])
args = sys.argv[1:]
with open(HOME / "calls.jsonl", "a") as calls:
    calls.write(json.dumps(args) + "\n")
state = json.loads((HOME / "state.json").read_text())
text = " ".join(args)
what = " ".join([one for one in (args[2:] if args[0] == "--region" else args) if not one.startswith("--")][:2])
# Everything is looked for by tag, so that a wrong tag finds nothing.
ours = state["things"] if "Name=tag:Project,Values=green-fruit-yue2" in text else {}
kind = {"instances": "instance", "nat-gateways": "nat", "addresses": "address", "vpcs": "vpc", "security-groups": "group", "route-tables": "table"}
looked_for = kind.get(what.removeprefix("ec2 describe-")) if what.startswith("ec2 describe-") else None


def option(name):
    return args[args.index(name) + 1]


def save():
    (HOME / "state.json").write_text(json.dumps(state))


def drop(identity):
    if identity in state.get("stuck", []):
        return
    state["things"] = {name: value for name, value in state["things"].items() if value != identity}
    save()


if what == "sts get-caller-identity":
    print("111122223333")
elif what == "ec2 describe-security-groups" and "--group-ids" in args:
    print(state.get("inbound", 0))
elif what == "ec2 describe-subnets":
    print("subnet-nat" if "Values=green-fruit-yue2-nat" in text else "us-west-2a\tsubnet-a\nus-west-2b\tsubnet-b") if ours else None
elif what == "ec2 describe-instances" and "shutting-down" in text:
    print(state.get("ending", ""))
elif what == "ec2 wait":
    state.pop("ending", None) if "instance-terminated" in args else None
    save()
elif looked_for:
    print(ours.get(looked_for, "" if looked_for in ("nat", "address") else "None"))
elif what == "ec2 describe-instance-type-offerings":
    print("us-west-2b\tus-west-2a\tus-west-2a")
elif what == "ec2 describe-spot-price-history":
    for zone, price in state["prices"].get(option("--instance-types"), {}).items():
        print(f"{zone}\t{price}")
elif what == "ec2 run-instances":
    if "--dry-run" in args:
        sys.exit("An error occurred (DryRunOperation)")
    place = f"{option('--instance-type')} {option('--subnet-id')}"
    if error := state.get("errors", {}).get(place):
        sys.exit(f"An error occurred ({error})")
    state["things"]["instance"] = "i-new"
    save()
    print("i-new")
elif what == "ec2 allocate-address":
    state["things"]["address"] = "eip-new"
    save()
    print("eip-new")
elif what == "ec2 create-nat-gateway":
    state["things"]["nat"] = "nat-new"
    save()
    print("nat-new")
elif what == "ec2 terminate-instances":
    state["ending"] = option("--instance-ids")
    drop(option("--instance-ids"))
elif what == "ec2 delete-nat-gateway":
    drop(option("--nat-gateway-id"))
elif what == "ec2 release-address":
    drop(option("--allocation-id"))
elif what in ("iam get-role", "s3api head-bucket", "s3api head-object"):
    sys.exit(0 if state.get("has_all") or any(re.fullmatch(one, args[-1]) for one in state.get("exists", [])) else 255)
elif what == "ssm start-session":
    drop(option("--target"))  # the machine ends, so that tunnel.sh does too
elif what.startswith("ec2 create-"):
    print(what.removeprefix("ec2 create-") + "-new")
