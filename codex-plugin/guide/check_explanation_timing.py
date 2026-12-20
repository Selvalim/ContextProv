"""Check recorded output availability at the start of a requesting operation."""
from datetime import datetime


def purpose_output_timing_errors(operations, rows):
    by_id = {op['operation_id']: op for op in operations}
    output_owner = {item['content_id']: op for op in operations
                    for item in op.get('output', [])}
    errors = []
    for row in rows:
        start = by_id[row['operation_id']].get('timing', {}).get('started_at')
        if not start:
            continue
        for ref in row.get('purpose_evidence', []):
            owner = output_owner.get(ref.get('content_id')) if ref.get('kind') == 'content' else None
            end = owner.get('timing', {}).get('ended_at') if owner else None
            if end and datetime.fromisoformat(end.replace('Z', '+00:00')) > datetime.fromisoformat(start.replace('Z', '+00:00')):
                errors.append(f"{row['operation_id']}: purpose output {ref['content_id']} returned after request started ({end} > {start})")
    return errors
