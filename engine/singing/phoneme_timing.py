"""Compact, optional render metadata. Never infer phone boundaries from lyrics."""
import math


def phoneme_timing(phones, duration_ms, rendered=None):
    """Use input note ordinals, not sorted project positions or internal note IDs."""
    rows = []
    for phone in phones:
        if getattr(phone, 'error', False):
            continue
        parent = getattr(phone, 'parent', None)
        owner = getattr(parent, 'extends', None) or parent or phone
        note = getattr(owner, '_app_index', -1)
        index = getattr(phone, 'index', -1)
        text = (getattr(phone, 'phoneme_mapped', '') or phone.phoneme or '').strip()
        if note < 0 or index < 0 or not text or len(text) > 96:
            continue
        start, end = phone.position_ms, phone.end_ms
        if not (math.isfinite(start) and math.isfinite(end)):
            continue
        if rendered is not None and (start, end) not in rendered:
            continue
        start, end = round(max(0., start), 3), round(min(duration_ms, end), 3)
        if end > start:
            rows.append([note, index, text, start, end])
            if len(rows) > 20000:
                return []  # keep the result bounded and avoid a partial final note
    return rows
