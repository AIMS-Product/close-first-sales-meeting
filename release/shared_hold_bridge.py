"""QA-owned bridge to the shared owner's Store; one process holds the outer fence.

Protocol is local stdin/stdout JSON. Import is pinned to a reviewed module hash.
No Close requests or hold removal operations exist in this bridge.
"""
import hashlib
import importlib.util
import json
from pathlib import Path
import sys


def main():
    module_path, expected_hash, database_path, lead_id = sys.argv[1:]
    path = Path(module_path).resolve()
    if hashlib.sha256(path.read_bytes()).hexdigest() != expected_hash:
        raise ValueError('Shared hold implementation changed')
    if not Path(database_path).is_file():
        raise ValueError('Shared persistent hold store missing')
    spec = importlib.util.spec_from_file_location('shared_workflow_holds', path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    store = module.Store(database_path)
    try:
        with store.serialized():
            print(json.dumps({'locked': True, 'holds': store.holds(lead_id)}), flush=True)
            for line in sys.stdin:
                command = json.loads(line)
                if command['operation'] == 'acquire_qa':
                    if store.holds(lead_id):
                        raise ValueError('Existing hold requires reconciliation')
                    store.acquire(lead_id, 'qa', command['release_id'], command['entered_at'],
                                  command['deadline'], {'original_closer_id': command['original_closer_id']})
                    print(json.dumps({'acquired': True}), flush=True)
                elif command['operation'] == 'read':
                    print(json.dumps({'holds': store.holds(lead_id)}), flush=True)
                elif command['operation'] == 'close':
                    print(json.dumps({'closed': True}), flush=True)
                    return
                else:
                    raise ValueError('Unsupported bridge operation')
    finally:
        store.close()


if __name__ == '__main__':
    main()
