"""Compatibility alias; canonical implementation lives in app.services.vitals.fall_watch_fusion."""
import sys
from app.services.vitals import fall_watch_fusion as _impl

sys.modules[__name__] = _impl
