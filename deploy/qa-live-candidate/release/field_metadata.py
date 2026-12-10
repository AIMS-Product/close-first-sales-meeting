"""Short-lived native field/status metadata; lead and ownership reads stay live."""
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path

MAX_METADATA_AGE_SECONDS = 30


def valid_metadata(definitions, statuses, fields, organization_id):
    return (isinstance(definitions, dict) and set(definitions) == set(fields)
            and all(isinstance(definitions[key], dict)
                    and definitions[key].get('id') == field
                    and definitions[key].get('organization_id') == organization_id
                    for key, field in fields.items())
            and isinstance(statuses, dict) and set(statuses) == {'lead', 'opportunity'}
            and all(isinstance(rows, list) and rows
                    and all(isinstance(row, dict) and isinstance(row.get('id'), str)
                            and row.get('organization_id') == organization_id for row in rows)
                    for rows in statuses.values()))


def read_field_metadata(get, fields, organization_id, cache_from=None, at=None):
    clock = at or (lambda: datetime.now(timezone.utc))
    rejected = None
    if cache_from:
        try:
            content = Path(cache_from).read_bytes()
            cached = json.loads(content)
            stamp = cached.get('metadataCapturedAt') or cached.get('databaseIdentity', {}).get('captured_at')
            captured = datetime.fromisoformat(stamp.replace('Z', '+00:00')) if isinstance(stamp, str) else None
            age = (clock() - captured).total_seconds() if captured and captured.tzinfo else None
            if (cached.get('organizationId') == organization_id and cached.get('fields') == fields
                    and age is not None and 0 <= age <= MAX_METADATA_AGE_SECONDS
                    and valid_metadata(cached.get('definitions'), cached.get('statuses'), fields, organization_id)):
                return cached['definitions'], cached['statuses'], stamp, {
                    'mode': 'reused_native_metadata', 'source': str(Path(cache_from).resolve()),
                    'sha256': hashlib.sha256(content).hexdigest(), 'capturedAt': stamp,
                    'maximumAgeSeconds': MAX_METADATA_AGE_SECONDS}
            rejected = 'cache_stale_future_or_contract_mismatch'
        except (OSError, ValueError, TypeError, AttributeError):
            rejected = 'cache_unavailable_or_malformed'
    captured = clock().isoformat()
    definitions = {key: get('/custom_field/lead/' + field + '/') for key, field in fields.items()}
    statuses = {kind: get('/status/' + kind + '/')['data'] for kind in ('lead', 'opportunity')}
    if not valid_metadata(definitions, statuses, fields, organization_id):
        raise ValueError('Native field/status metadata contract unverified')
    return definitions, statuses, captured, {
        'mode': 'fresh_native_metadata', 'capturedAt': captured,
        'cacheRejectedReason': rejected, 'maximumAgeSeconds': MAX_METADATA_AGE_SECONDS}
