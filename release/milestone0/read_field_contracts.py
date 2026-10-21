"""Read only existing origin/tier field definitions; never edits fields or leads."""
import argparse
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import requests

FIELDS = {
    'entry_source': 'cf_FI1V2Zw8M0aoSg7yJKJo0wb8NbRU8LafnkgHrpLcfYA',
    'lead_tier': 'cf_Mpz1pnxLOSjscFDAErSDYOV0PSjlWKXSgBN4jWd73sM',
    'business_line': 'cf_aJlNlilQZIgLLuhcymNN8fiOzewnFxrbWjLZFPmsucO',
}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--output', required=True)
    args = parser.parse_args()
    output = Path(args.output)
    if output.exists(): raise ValueError('Refuse to overwrite evidence')
    os.umask(0o077)
    session = requests.Session()
    session.auth = (os.environ['CLOSE_API_KEY'], '')
    fields = {}
    for name, identity in FIELDS.items():
        response = session.get('https://api.close.com/api/v1/custom_field/lead/' + identity + '/', timeout=30)
        response.raise_for_status()
        field = response.json()
        if field.get('id') != identity or field.get('organization_id') != 'orga_Qwbx9tyUrl7Jdjurg9xJ8N6w1MN4PD2NQOgIhd8r7rC':
            raise ValueError('Field identity mismatch')
        fields[name] = {key: field.get(key) for key in ('id', 'organization_id', 'name', 'type', 'choices', 'accepts_multiple_values')}
        fields[name]['response_sha256'] = hashlib.sha256(response.content).hexdigest()
    output.write_text(json.dumps({'captured_at': datetime.now(timezone.utc).isoformat(), 'fields': fields,
                                  'get_requests': len(fields), 'production_writes': 0}, indent=2))
    print(json.dumps({'get_requests': len(fields), 'production_writes': 0, 'field_names': list(fields)}))


if __name__ == '__main__': main()
