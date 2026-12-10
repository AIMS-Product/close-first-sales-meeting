"""Shared parsing for timezone-aware opt-out evidence timestamps."""
import datetime as dt


def timestamp(value):
    result = value if isinstance(value, dt.datetime) else dt.datetime.fromisoformat(value.replace("Z", "+00:00"))
    if result.tzinfo is None:
        raise ValueError("Evidence timestamp requires a timezone")
    return result.astimezone(dt.timezone.utc)
