"""Compatibility alias; canonical implementation lives in app.services.scheduler.appointment_history."""
import sys
from app.services.scheduler import appointment_history as _impl

sys.modules[__name__] = _impl
