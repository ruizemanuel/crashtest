#!/usr/bin/env bash
# Canary Docker gate: rates the zoo's canary tools on an eve version the way the canary lab does (setup with network,
# then the network cut, then the lanes one at a time), inside a node:24 container with 4 CPUs. The repository is cloned
# from a read-only mount at its committed HEAD; the setup script and the lane commands are the agent's own, printed by
# node on the host. Usage (Git Bash or any POSIX shell, from apps/crashtest):
#   scripts/canary-docker.sh <version> <outDir>
# It writes <outDir>/setup.log, setup.time, eve-version, and for each tool <tool>.json, <tool>.err and <tool>.time
# (GNU time -v: user and system seconds are the CPU the step used).
set -euo pipefail
export MSYS_NO_PATHCONV=1

version=${1:?usage: canary-docker.sh <version> <outDir>}
out=${2:?usage: canary-docker.sh <version> <outDir>}
IMAGE=node:24-bookworm
TOOLS="naive approval_naive"

# Native paths: with MSYS_NO_PATHCONV set, Windows programs (git, node, docker) get paths exactly as written.
app=$(cd "$(dirname "$0")/.." && { pwd -W 2>/dev/null || pwd; })
root=$(git -C "$app" rev-parse --show-toplevel)
mount=$root
mkdir -p "$out"

agent() { (cd "$app" && node --input-type=module -e "const m = await import('./agent/lib/lab.ts'); process.stdout.write(m.$1(process.argv[1]));" "$2"); }
setup=$(agent canarySetupScript "$version")

name="ct-canary-${version//./-}-$$"
trap 'docker rm -f "$name" >/dev/null 2>&1 || true' EXIT
inside() { docker exec -e CI=1 -e COREPACK_ENABLE_DOWNLOAD_PROMPT=0 -w /work/crashtest "$name" "$@"; }

docker run -d --name "$name" --cpus 4 -v "$mount:/src:ro" "$IMAGE" sleep infinity >/dev/null
docker exec "$name" bash --noprofile --norc -c "set -euo pipefail
  apt-get update -qq >/dev/null && apt-get install -y -qq lsof time >/dev/null
  git config --global --add safe.directory '*'
  git clone -q /src /work/crashtest"
echo "canary-docker: $(docker exec "$name" git -C /work/crashtest rev-parse --short HEAD) on eve $version${CRASHTEST_RUNTIME:+ (CRASHTEST_RUNTIME=$CRASHTEST_RUNTIME)}"

printf '%s' "$setup" | docker exec -i "$name" bash --noprofile --norc -c 'cat > /work/setup.sh'
inside /usr/bin/time -v -o /work/setup.time bash --noprofile --norc /work/setup.sh > "$out/setup.log" 2>&1 || {
  tail -20 "$out/setup.log" >&2
  exit 4
}
docker cp "$name:/work/setup.time" "$out/setup.time" >/dev/null
inside cat .ct/eve-version > "$out/eve-version"
echo "canary-docker: the zoo installed eve $(cat "$out/eve-version")"

docker network disconnect bridge "$name"
if docker exec "$name" curl -sS --max-time 5 -o /dev/null https://registry.npmjs.org/ 2>/dev/null; then
  echo "canary-docker: the container still reaches the registry after the network cut" >&2
  exit 5
fi

for tool in $TOOLS; do
  command=$(agent canaryLaneCommand "$tool")
  status=0
  inside /usr/bin/time -v -o "/work/$tool.time" bash --noprofile --norc -c "$command" > "$out/$tool.json" 2> "$out/$tool.err" || status=$?
  docker cp "$name:/work/$tool.time" "$out/$tool.time" >/dev/null
  echo "canary-docker: lane $tool exit $status"
  [ "$status" -eq 0 ] || exit 6
done
