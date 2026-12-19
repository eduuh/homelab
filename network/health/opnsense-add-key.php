<?php
// Append one authorized_keys line (stdin) to OPNsense's root user, keeping
// every existing key. Used by deploy-health-key.sh.
require_once 'config.inc';
$line = trim(stream_get_contents(STDIN));
$parts = preg_split('/\s+/', $line);
$body = $parts[2] ?? '';
if (!preg_match('#^[A-Za-z0-9+/]+=*$#', $body)) { fwrite(STDERR, "bad key line\n"); exit(1); }
$cfg = \OPNsense\Core\Config::getInstance();
foreach ($cfg->object()->system->user as $u) {
    if ((string)$u->name !== 'root') continue;
    $keys = base64_decode((string)$u->authorizedkeys);
    if (strpos($keys, $body) !== false) { echo "  already in config\n"; exit(0); }
    $before = substr_count($keys, 'ssh-');
    $u->authorizedkeys = base64_encode(rtrim($keys) . "\n" . $line . "\n");
    $cfg->save();
    echo "  added (root had $before keys, kept all)\n";
    exit(0);
}
fwrite(STDERR, "no root user\n"); exit(1);
