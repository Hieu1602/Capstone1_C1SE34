"""
ai/audio/ – Audio event classification module.
"""

from src.ai.audio.keyword_spotter import VietnameseKeywordSpotter
from src.ai.audio.sound_classifier import SoundClassifier, AudioAlertEvent

__all__ = ["SoundClassifier", "AudioAlertEvent", "VietnameseKeywordSpotter"]
