#!/usr/bin/env bash
# Pull, test, deploy and upgrade the installations. Stops at the first failing step.
set -euo pipefail

SITE="one-atlas-wmok.atlassian.net"
cd "$(dirname "$0")"

step() { printf '\n==> %s\n' "$*"; }

step "Discard local package-lock.json changes"
git checkout -- package-lock.json

step "Pull"
git pull --ff-only

step "Install dependencies"
npm install

step "Unit tests"
npm test

# --approve pre-approves the major-version prompt that a scope change raises
# (forge deploy reference, "Pre-approval"); without a pending approval it has nothing to approve.
step "Deploy"
forge deploy --non-interactive --approve MAJOR_VERSION_RULE

# --non-interactive and --confirm-scopes are documented options of forge install (CLI reference).
step "Upgrade Jira installation"
forge install --upgrade --non-interactive --confirm-scopes -p jira --site "$SITE"

step "Upgrade Confluence installation"
forge install --upgrade --non-interactive --confirm-scopes -p confluence --site "$SITE"

step "Done"
