# The smoke harness defines the variables consumed here before sourcing this
# file. Keep command selection isolated so the workspace and container paths
# can be exercised with stub commands.
generate_bootstrap_invite_url() {
  local bootstrap_output
  local bootstrap_status
  local -a bootstrap_command
  if [[ "$SMOKE_BOOTSTRAP_CLI_FROM_WORKSPACE" == "true" ]]; then
    if [[ -z "$SMOKE_BOOTSTRAP_HOST_DATABASE_URL" ]]; then
      echo "Smoke bootstrap failed: workspace CLI requires SMOKE_BOOTSTRAP_HOST_DATABASE_URL" >&2
      return 1
    fi
    bootstrap_command=(
      timeout 20s env
      "DATABASE_URL=$SMOKE_BOOTSTRAP_HOST_DATABASE_URL"
      "PROPRIO_HOME=$DATA_DIR"
      "PROPRIO_DEPLOYMENT_MODE=$PROPRIO_DEPLOYMENT_MODE"
      "PROPRIO_DEPLOYMENT_EXPOSURE=$PROPRIO_DEPLOYMENT_EXPOSURE"
      "PROPRIO_PUBLIC_URL=$PROPRIO_PUBLIC_URL"
      node "$REPO_ROOT/cli/node_modules/tsx/dist/cli.mjs"
      "$REPO_ROOT/cli/src/index.ts" auth bootstrap-ceo
      --base-url "$PROPRIO_PUBLIC_URL"
    )
  else
    bootstrap_command=(
      docker exec
      -e "PROPRIO_DEPLOYMENT_MODE=$PROPRIO_DEPLOYMENT_MODE"
      -e "PROPRIO_DEPLOYMENT_EXPOSURE=$PROPRIO_DEPLOYMENT_EXPOSURE"
      -e "PROPRIO_PUBLIC_URL=$PROPRIO_PUBLIC_URL"
      -e PROPRIO_HOME=/proprio
      "$CONTAINER_NAME" bash -lc
      'timeout 20s npx --yes "proprio@${PROPRIO_VERSION}" auth bootstrap-ceo --data-dir "$PROPRIO_HOME" --base-url "$PROPRIO_PUBLIC_URL"'
    )
  fi

  if bootstrap_output="$("${bootstrap_command[@]}" 2>&1)"; then
    bootstrap_status=0
  else
    bootstrap_status=$?
  fi

  if [[ $bootstrap_status -ne 0 && $bootstrap_status -ne 124 ]]; then
    echo "Smoke bootstrap failed: could not run bootstrap-ceo inside container" >&2
    printf '%s\n' "$bootstrap_output" >&2
    return 1
  fi

  local invite_url
  invite_url="$(
    printf '%s\n' "$bootstrap_output" \
      | grep -o 'https\?://[^[:space:]]*/invite/pcp_bootstrap_[[:alnum:]]*' \
      | tail -n 1
  )"

  if [[ -z "$invite_url" ]]; then
    echo "Smoke bootstrap failed: bootstrap-ceo did not print an invite URL" >&2
    printf '%s\n' "$bootstrap_output" >&2
    return 1
  fi

  if [[ $bootstrap_status -eq 124 ]]; then
    echo "    Smoke bootstrap: bootstrap-ceo timed out after printing invite URL; continuing" >&2
  fi

  printf '%s\n' "$invite_url"
}
