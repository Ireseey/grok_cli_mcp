#!/bin/sh
# Decide how grok-legacy should reach auth.x.ai. Does not change mounts,
# does not set a proxy, and does not touch /usr/local/bin/grok.
# Live lookups run unless LEGACY_NET_V4_IP is set (tests).
# LEGACY_NET_APPLY=0 prints the decision and does not edit the hosts file.
set -eu

hosts_file=${LEGACY_NET_HOSTS:-/etc/hosts}
apply=${LEGACY_NET_APPLY:-1}

log() {
  echo "grok-cli-mcp: $*" >&2
}

is_ipv4() {
  printf '%s' "$1" | grep -Eq '^([0-9]{1,3}\.){3}[0-9]{1,3}$' || return 1
  oldifs=$IFS
  IFS=.
  # shellcheck disable=SC2086
  set -- $1
  IFS=$oldifs
  [ "$#" -eq 4 ] || return 1
  for n in "$1" "$2" "$3" "$4"; do
    [ "$n" -le 255 ] 2>/dev/null || return 1
  done
  return 0
}

# Addresses grok-legacy must not be pinned to. 198.18.0.0/15 is fake-ip.
is_unpinnable() {
  ip=$1
  is_ipv4 "$ip" || return 0
  case $ip in
    198.18.*|198.19.*) return 0 ;;
    0.*|10.*|127.*|169.254.*|192.168.*|255.*) return 0 ;;
    172.1[6-9].*|172.2[0-9].*|172.3[0-1].*) return 0 ;;
    100.6[4-9].*|100.[7-9][0-9].*|100.1[0-1][0-9].*|100.12[0-7].*) return 0 ;;
  esac
  return 1
}

curl_ok() {
  family=$1
  code=$(curl "-$family" -sS -o /dev/null -w '%{http_code}' --connect-timeout 5 --max-time 8 https://auth.x.ai/ 2>/dev/null || true)
  [ -n "$code" ] && [ "$code" != "000" ]
}

resolve_ok() {
  ip=$1
  code=$(curl -4 -sS -o /dev/null -w '%{http_code}' --connect-timeout 5 --max-time 8 --resolve "auth.x.ai:443:${ip}" https://auth.x.ai/ 2>/dev/null || true)
  [ -n "$code" ] && [ "$code" != "000" ]
}

public_a() {
  if [ -n "${LEGACY_NET_ALT_IP+x}" ]; then
    printf '%s' "$LEGACY_NET_ALT_IP"
    return 0
  fi
  node <<'NODE'
const dgram = require("node:dgram");
const servers = ["1.1.1.1", "8.8.8.8"];
function query(server) {
  return new Promise((resolve) => {
    const id = Buffer.from([0x21, 0x43]);
    const header = Buffer.concat([id, Buffer.from([0x01, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00])]);
    const qname = Buffer.concat(["auth", "x", "ai"].map((p) => Buffer.concat([Buffer.from([p.length]), Buffer.from(p)])).concat([Buffer.from([0])]));
    const msg = Buffer.concat([header, qname, Buffer.from([0x00, 0x01, 0x00, 0x01])]);
    const sock = dgram.createSocket("udp4");
    const timer = setTimeout(() => { sock.close(); resolve(""); }, 2000);
    sock.once("error", () => { clearTimeout(timer); try { sock.close(); } catch {} resolve(""); });
    sock.once("message", (buf) => {
      clearTimeout(timer);
      try { sock.close(); } catch {}
      try {
        const an = buf.readUInt16BE(6);
        let i = 12;
        const skip = () => {
          while (i < buf.length) {
            const l = buf[i];
            if (l === 0) { i += 1; return; }
            if ((l & 0xc0) === 0xc0) { i += 2; return; }
            i += 1 + l;
          }
        };
        skip();
        i += 4;
        for (let n = 0; n < an; n++) {
          skip();
          const typ = buf.readUInt16BE(i);
          const rdlen = buf.readUInt16BE(i + 8);
          i += 10;
          if (typ === 1 && rdlen === 4) {
            resolve([...buf.subarray(i, i + 4)].join("."));
            return;
          }
          i += rdlen;
        }
      } catch {}
      resolve("");
    });
    sock.send(msg, 53, server);
  });
}
(async () => {
  for (const server of servers) {
    const ip = await query(server);
    if (ip) { process.stdout.write(ip); return; }
  }
})();
NODE
}

already_pinned() {
  grep -qE '(^|[[:space:]])auth\.x\.ai([[:space:]]|$)' "$hosts_file" 2>/dev/null
}

pin() {
  ip=$1
  why=$2
  if already_pinned; then
    log "auth.x.ai already in $hosts_file; leaving it ($why)"
    return 0
  fi
  if [ "$apply" != "1" ]; then
    log "would pin auth.x.ai to $ip ($why)"
    return 0
  fi
  echo "$ip auth.x.ai" >> "$hosts_file"
  log "pinned auth.x.ai to $ip in $hosts_file ($why). Did not set a proxy and did not change the mount."
}

if [ -n "${LEGACY_NET_V4_IP+x}" ]; then
  v4=$LEGACY_NET_V4_IP
  v6=${LEGACY_NET_V6_IP:-}
  v4_ok=${LEGACY_NET_V4_OK:-0}
  v6_ok=${LEGACY_NET_V6_OK:-0}
  alt_ok=${LEGACY_NET_ALT_OK:-0}
else
  v4=$(getent ahostsv4 auth.x.ai 2>/dev/null | awk 'NR==1 { print $1 }')
  v6=$(getent ahostsv6 auth.x.ai 2>/dev/null | awk 'NR==1 { print $1 }')
  v4_ok=0
  v6_ok=0
  alt_ok=0
  if [ -n "$v4" ] && curl_ok 4; then
    v4_ok=1
  fi
  if [ -n "$v6" ] && curl_ok 6; then
    v6_ok=1
  fi
fi

log "auth.x.ai v4=${v4:-none} v4_ok=$v4_ok v6=${v6:-none} v6_ok=$v6_ok"

# ::ffff:a.b.c.d is an IPv4-mapped address, not an AAAA. curl -6 fails on it
# even when the A record connects. Do not pin for that.
case ${v6:-} in
  ::ffff:*)
    log "ignoring IPv4-mapped address $v6; it is not an AAAA blackhole"
    v6=
    v6_ok=0
    ;;
esac

if [ -n "$v4" ] && ! is_unpinnable "$v4"; then
  :
elif [ -n "$v4" ] && is_ipv4 "$v4"; then
  case $v4 in
    198.18.*|198.19.*)
      alt=$(public_a)
      alt=$(printf '%s' "$alt" | tr -d '[:space:]')
      if [ -z "${LEGACY_NET_V4_IP+x}" ] && [ -n "$alt" ]; then
        if resolve_ok "$alt"; then alt_ok=1; else alt_ok=0; fi
      fi
      if [ -n "$alt" ] && ! is_unpinnable "$alt" && [ "$alt_ok" = "1" ]; then
        pin "$alt" "local resolver returned fake-ip $v4; public A connects"
      else
        log "local resolver returned fake-ip ${v4} for auth.x.ai. Not pinning it and not setting a proxy. Compare getent on the host; if the host A is a real address, pin that A in this container's /etc/hosts only."
      fi
      exit 0
      ;;
  esac
fi

if [ -n "$v4" ] && is_unpinnable "$v4"; then
  log "refusing to pin auth.x.ai to $v4. Not a missing mount and not a proxy setting."
  exit 0
fi

if [ "$v4_ok" = "1" ] && [ -n "$v6" ] && [ "$v6_ok" != "1" ]; then
  pin "$v4" "AAAA ${v6} did not connect; A did. grok-legacy connect was waiting on the AAAA blackhole"
  exit 0
fi

if [ "$v4_ok" != "1" ] && [ "$v6_ok" != "1" ]; then
  log "direct TCP to auth.x.ai failed on the resolved addresses. Connect timeout is that TCP failure, not a missing mount. GET /oauth2/device/code is 405 Allow: POST; the CLI already POSTs. login --oauth does not call device/code, but the token exchange still needs this TCP. Not setting a proxy."
  exit 0
fi

log "auth.x.ai connect needs no /etc/hosts pin"
exit 0
