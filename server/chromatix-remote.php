<?php
/**
 * Generic token-protected bidirectional remote control endpoint for Chromatix.
 *
 * Deployment:
 * - Place this file in your web root (e.g. /chromatix-remote.php).
 * - Store a high-entropy random token outside the web root at:
 *     dirname(__DIR__) . '/chromatix-remote-secret.txt'  (chmod 600)
 *   or provide it via the CHROMATIX_REMOTE_TOKEN environment variable.
 * - State and queued commands are persisted outside the web root at:
 *     dirname(__DIR__) . '/chromatix-remote-state.json'  (chmod 600)
 */

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');

function send_json($status, $payload) {
    http_response_code($status);
    echo json_encode($payload, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
    exit;
}

function now_ms() {
    return (int) round(microtime(true) * 1000);
}

$method = isset($_SERVER['REQUEST_METHOD']) ? strtoupper($_SERVER['REQUEST_METHOD']) : 'GET';

if ($method === 'OPTIONS') {
    header('Allow: GET, POST, OPTIONS');
    http_response_code(204);
    exit;
}

if ($method !== 'GET' && $method !== 'POST') {
    header('Allow: GET, POST, OPTIONS');
    send_json(405, array('error' => 'method_not_allowed'));
}

// Fail-closed secret loading (outside web root or env var)
$secretFile = dirname(__DIR__) . '/chromatix-remote-secret.txt';
$expectedToken = '';
if (is_file($secretFile) && is_readable($secretFile)) {
    $rawSecret = @file_get_contents($secretFile);
    if ($rawSecret !== false) {
        $expectedToken = trim($rawSecret);
    }
}
if ($expectedToken === '') {
    $envSecret = getenv('CHROMATIX_REMOTE_TOKEN');
    if (is_string($envSecret)) {
        $expectedToken = trim($envSecret);
    }
}
if ($expectedToken === '') {
    send_json(503, array('error' => 'remote_control_not_configured'));
}

// Extract token from Authorization: Bearer <token> or X-Remote-Token: <token>
$providedToken = '';
$authHeader = '';
if (isset($_SERVER['HTTP_AUTHORIZATION'])) {
    $authHeader = trim((string) $_SERVER['HTTP_AUTHORIZATION']);
} elseif (isset($_SERVER['REDIRECT_HTTP_AUTHORIZATION'])) {
    $authHeader = trim((string) $_SERVER['REDIRECT_HTTP_AUTHORIZATION']);
}

if ($authHeader !== '' && stripos($authHeader, 'Bearer ') === 0) {
    $providedToken = trim(substr($authHeader, 7));
} elseif (isset($_SERVER['HTTP_X_REMOTE_TOKEN'])) {
    $providedToken = trim((string) $_SERVER['HTTP_X_REMOTE_TOKEN']);
} elseif (function_exists('getallheaders')) {
    $headers = getallheaders();
    if (is_array($headers)) {
        foreach ($headers as $name => $value) {
            $lower = strtolower((string) $name);
            if ($lower === 'authorization' && stripos(trim((string) $value), 'Bearer ') === 0) {
                $providedToken = trim(substr(trim((string) $value), 7));
                break;
            }
            if ($lower === 'x-remote-token') {
                $providedToken = trim((string) $value);
                break;
            }
        }
    }
}

$tokenValid = $providedToken !== '' && hash_equals($expectedToken, $providedToken);

// POST body is read early so that the single unauthenticated request type
// (claim_pairing) can be recognised. Every other request requires a valid token.
$rawBody = '';
$data = null;
if ($method === 'POST') {
    $rawBody = file_get_contents('php://input', false, null, 0, 16384 + 1);
    if ($rawBody === false) {
        $rawBody = '';
    }
    if (strlen($rawBody) <= 16384) {
        $decodedBody = json_decode($rawBody, true);
        if (is_array($decodedBody)) {
            $data = $decodedBody;
        }
    }
}
$isPairingClaim = $method === 'POST' && is_array($data) && isset($data['type']) && $data['type'] === 'claim_pairing';

if (!$tokenValid && !$isPairingClaim) {
    send_json(401, array('error' => 'unauthorized'));
}

// Constants
$MAX_BODY_BYTES = 16384;
$PAIRING_DEFAULT_TTL_S = 300;
$PAIRING_MIN_TTL_S = 60;
$PAIRING_MAX_TTL_S = 600;
$PAIRING_MAX_ATTEMPTS = 5;
$MAX_QUEUE_SIZE = 20;
$COMMAND_TTL_MS = 300000; // 5 minutes
$ALLOWED_COMMANDS = array(
    'play' => true,
    'pause' => true,
    'toggle' => true,
    'next' => true,
    'prev' => true,
    'seek' => true,
    'playAlbum' => true,
    'playArtist' => true,
    'playTrack' => true,
    'playPlaylist' => true,
    'shuffle' => true,
);

$stateFile = dirname(__DIR__) . '/chromatix-remote-state.json';

function default_state() {
    return array(
        'latestId' => 0,
        'commands' => array(),
        'lastState' => null,
        'lastAck' => null,
        'pairing' => null,
    );
}

function prune_commands($commands, $nowMs, $ttlMs, $maxSize) {
    if (!is_array($commands)) {
        return array();
    }
    $cutoff = $nowMs - $ttlMs;
    $kept = array();
    foreach ($commands as $cmd) {
        if (!is_array($cmd) || !isset($cmd['id']) || !isset($cmd['createdAt'])) {
            continue;
        }
        if ((int) $cmd['createdAt'] >= $cutoff) {
            $kept[] = $cmd;
        }
    }
    if (count($kept) > $maxSize) {
        $kept = array_slice($kept, -$maxSize);
    }
    return array_values($kept);
}

function with_state_lock($stateFile, $mutate, $callback) {
    $fp = @fopen($stateFile, 'c+');
    if ($fp === false) {
        send_json(500, array('error' => 'state_open_failed'));
    }
    @chmod($stateFile, 0600);

    $lockType = $mutate ? LOCK_EX : LOCK_SH;
    if (!flock($fp, $lockType)) {
        fclose($fp);
        send_json(500, array('error' => 'state_lock_failed'));
    }

    $raw = stream_get_contents($fp);
    $state = default_state();
    if (is_string($raw) && trim($raw) !== '') {
        $decoded = json_decode($raw, true);
        if (is_array($decoded)) {
            $state['latestId'] = isset($decoded['latestId']) ? (int) $decoded['latestId'] : 0;
            $state['commands'] = isset($decoded['commands']) && is_array($decoded['commands']) ? $decoded['commands'] : array();
            $state['lastState'] = isset($decoded['lastState']) ? $decoded['lastState'] : null;
            $state['lastAck'] = isset($decoded['lastAck']) ? $decoded['lastAck'] : null;
            $state['pairing'] = isset($decoded['pairing']) && is_array($decoded['pairing']) ? $decoded['pairing'] : null;
        }
    }

    $result = $callback($state);

    if ($mutate) {
        $jsonFlags = JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE;
        if (defined('JSON_INVALID_UTF8_SUBSTITUTE')) {
            $jsonFlags |= JSON_INVALID_UTF8_SUBSTITUTE;
        }
        $encoded = json_encode($state, $jsonFlags);
        if ($encoded !== false) {
            rewind($fp);
            ftruncate($fp, 0);
            fwrite($fp, $encoded);
            fflush($fp);
        }
    }

    flock($fp, LOCK_UN);
    fclose($fp);
    return $result;
}

if ($method === 'GET') {
    $now = now_ms();
    $view = isset($_GET['view']) ? (string) $_GET['view'] : '';
    $sinceParam = isset($_GET['since']) ? (string) $_GET['since'] : '0';

    $response = with_state_lock($stateFile, false, function (&$state) use ($view, $sinceParam, $now, $COMMAND_TTL_MS, $MAX_QUEUE_SIZE) {
        $commands = prune_commands($state['commands'], $now, $COMMAND_TTL_MS, $MAX_QUEUE_SIZE);
        $latestId = (int) $state['latestId'];

        if ($view === 'status') {
            return array(
                'latestId' => $latestId,
                'pendingCount' => count($commands),
                'lastState' => $state['lastState'],
                'lastAck' => $state['lastAck'],
                'serverTime' => $now,
            );
        }

        if ($sinceParam === 'init') {
            return array(
                'commands' => array(),
                'latestId' => $latestId,
                'serverTime' => $now,
            );
        }

        $sinceId = is_numeric($sinceParam) ? (int) $sinceParam : 0;
        $filtered = array();
        foreach ($commands as $cmd) {
            if ((int) $cmd['id'] > $sinceId) {
                $filtered[] = $cmd;
            }
        }

        return array(
            'commands' => $filtered,
            'latestId' => $latestId,
            'serverTime' => $now,
        );
    });

    send_json(200, $response);
}

// POST handling
if (strlen($rawBody) > $MAX_BODY_BYTES) {
    send_json(413, array('error' => 'payload_too_large'));
}

if (!is_array($data) || !isset($data['type']) || !is_string($data['type'])) {
    send_json(400, array('error' => 'invalid_json'));
}

$type = $data['type'];
$now = now_ms();

function pairing_active($pairing, $nowMs) {
    return is_array($pairing)
        && isset($pairing['codeHash'], $pairing['expiresAt'])
        && is_string($pairing['codeHash'])
        && (int) $pairing['expiresAt'] >= $nowMs;
}

if ($type === 'claim_pairing') {
    $rawCode = isset($data['code']) && (is_string($data['code']) || is_int($data['code'])) ? (string) $data['code'] : '';
    $code = preg_replace('/[\s\-]+/', '', $rawCode);
    $formatOk = is_string($code) && preg_match('/^\d{6}$/', $code) === 1;

    $result = with_state_lock($stateFile, true, function (&$state) use ($code, $formatOk, $now, $PAIRING_MAX_ATTEMPTS) {
        if (!pairing_active(isset($state['pairing']) ? $state['pairing'] : null, $now)) {
            $state['pairing'] = null;
            return null;
        }
        if (!$formatOk || !hash_equals($state['pairing']['codeHash'], hash('sha256', $code))) {
            $attempts = (isset($state['pairing']['attempts']) ? (int) $state['pairing']['attempts'] : 0) + 1;
            if ($attempts >= $PAIRING_MAX_ATTEMPTS) {
                $state['pairing'] = null;
            } else {
                $state['pairing']['attempts'] = $attempts;
            }
            return null;
        }
        // One-time use: consume immediately on success.
        $state['pairing'] = null;
        return true;
    });

    if ($result !== true) {
        send_json(401, array('error' => 'invalid_or_expired_code'));
    }
    send_json(200, array('ok' => true, 'token' => $expectedToken));
}

if (!$tokenValid) {
    send_json(401, array('error' => 'unauthorized'));
}

if ($type === 'create_pairing') {
    $ttl = $PAIRING_DEFAULT_TTL_S;
    if (isset($data['ttlSeconds'])) {
        if (!is_int($data['ttlSeconds']) && !is_float($data['ttlSeconds'])) {
            send_json(400, array('error' => 'invalid_field_ttlSeconds'));
        }
        $ttl = (int) round($data['ttlSeconds']);
    }
    $ttl = max($PAIRING_MIN_TTL_S, min($PAIRING_MAX_TTL_S, $ttl));

    $code = str_pad((string) random_int(0, 999999), 6, '0', STR_PAD_LEFT);
    $expiresAt = $now + $ttl * 1000;

    with_state_lock($stateFile, true, function (&$state) use ($code, $expiresAt) {
        // At most one active pairing code: a new one replaces the old one.
        $state['pairing'] = array(
            'codeHash' => hash('sha256', $code),
            'expiresAt' => $expiresAt,
            'attempts' => 0,
        );
        return true;
    });

    send_json(200, array('ok' => true, 'code' => $code, 'expiresAt' => $expiresAt));
}

if ($type === 'command') {
    if (!isset($data['command']) || !is_string($data['command']) || !isset($ALLOWED_COMMANDS[$data['command']])) {
        send_json(400, array('error' => 'invalid_command'));
    }

    $cmd = array(
        'command' => $data['command'],
        'createdAt' => $now,
    );

    $stringFields = array('query', 'id', 'targetId', 'albumId', 'artistId', 'playlistId', 'trackId');
    foreach ($stringFields as $field) {
        if (isset($data[$field])) {
            if (!is_string($data[$field]) && !is_numeric($data[$field])) {
                send_json(400, array('error' => 'invalid_field_' . $field));
            }
            $val = trim((string) $data[$field]);
            if (strlen($val) > 512) {
                send_json(400, array('error' => 'field_too_long_' . $field));
            }
            if ($val !== '') {
                $destKey = ($field === 'id') ? 'targetId' : $field;
                $cmd[$destKey] = $val;
            }
        }
    }

    if (isset($data['shuffle'])) {
        if (!is_bool($data['shuffle'])) {
            send_json(400, array('error' => 'invalid_field_shuffle'));
        }
        $cmd['shuffle'] = $data['shuffle'];
    }

    if (isset($data['position'])) {
        if (!is_int($data['position']) && !is_float($data['position'])) {
            send_json(400, array('error' => 'invalid_field_position'));
        }
        if ($data['position'] < 0) {
            send_json(400, array('error' => 'invalid_field_position'));
        }
        $cmd['position'] = (int) round($data['position']);
    }

    $created = with_state_lock($stateFile, true, function (&$state) use ($cmd, $now, $COMMAND_TTL_MS, $MAX_QUEUE_SIZE) {
        $state['commands'] = prune_commands($state['commands'], $now, $COMMAND_TTL_MS, $MAX_QUEUE_SIZE);
        $nextId = ((int) $state['latestId']) + 1;
        $state['latestId'] = $nextId;
        $cmd['id'] = $nextId;
        $state['commands'][] = $cmd;
        if (count($state['commands']) > $MAX_QUEUE_SIZE) {
            $state['commands'] = array_values(array_slice($state['commands'], -$MAX_QUEUE_SIZE));
        }
        return $cmd;
    });

    send_json(200, array('ok' => true, 'command' => $created));
}

if ($type === 'state') {
    if (!isset($data['state']) || !is_array($data['state'])) {
        send_json(400, array('error' => 'invalid_state'));
    }

    $statePayload = $data['state'];
    $statePayload['updatedAt'] = $now;

    with_state_lock($stateFile, true, function (&$state) use ($statePayload, $now, $COMMAND_TTL_MS, $MAX_QUEUE_SIZE) {
        $state['commands'] = prune_commands($state['commands'], $now, $COMMAND_TTL_MS, $MAX_QUEUE_SIZE);
        $state['lastState'] = $statePayload;
        return true;
    });

    send_json(200, array('ok' => true, 'serverTime' => $now));
}

if ($type === 'ack') {
    if (!isset($data['commandId']) || !is_numeric($data['commandId']) || !isset($data['ok']) || !is_bool($data['ok'])) {
        send_json(400, array('error' => 'invalid_ack'));
    }

    $ackPayload = array(
        'commandId' => (int) $data['commandId'],
        'ok' => $data['ok'],
        'message' => isset($data['message']) && is_string($data['message']) ? substr($data['message'], 0, 512) : '',
        'updatedAt' => $now,
    );

    $statePayload = null;
    if (isset($data['state']) && is_array($data['state'])) {
        $statePayload = $data['state'];
        $statePayload['updatedAt'] = $now;
    }

    with_state_lock($stateFile, true, function (&$state) use ($ackPayload, $statePayload, $now, $COMMAND_TTL_MS, $MAX_QUEUE_SIZE) {
        $state['commands'] = prune_commands($state['commands'], $now, $COMMAND_TTL_MS, $MAX_QUEUE_SIZE);
        $state['lastAck'] = $ackPayload;
        if ($statePayload !== null) {
            $state['lastState'] = $statePayload;
        }
        return true;
    });

    send_json(200, array('ok' => true, 'serverTime' => $now));
}

send_json(400, array('error' => 'invalid_type'));
