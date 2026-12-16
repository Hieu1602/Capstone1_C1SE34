/**
 * TỔNG QUAN FILE: AudioEvidenceCard.tsx (features/alerts/components)
 * - Vai trò: Hiển thị bằng chứng âm thanh AI (cụm từ/từ khóa tiếng Việt thu được, nhãn âm thanh và trình phát đoạn .wav).
 * - Nơi sử dụng: `AlertDetailModal.tsx` và `IncidentDetailScreen.tsx`.
 */

import React, { useEffect, useState } from 'react';
import { View, Text, StyleSheet, Platform, ActivityIndicator } from 'react-native';
import { WebView } from 'react-native-webview';
import { Ionicons } from '@expo/vector-icons';
import { resolveIncidentMediaUrl } from '../../../services/camera';
import type { AudioEvidence } from '../utils/alertConfig';

interface AudioEvidenceCardProps {
  /** Dữ liệu bằng chứng âm thanh đã trích xuất từ sự cố. */
  audio: AudioEvidence;
  /** ID camera dùng khi xin ticket phát tệp `/recordings/*.wav`. */
  deviceId?: string | null;
  /** Cờ giao diện tối. */
  isDarkMode?: boolean;
  /** Bảng màu theme hiện hành. */
  colors?: any;
}

/**
 * Thẻ hiển thị câu nói / từ khóa thu được và trình phát đoạn ghi âm bằng chứng sự cố.
 */
export const AudioEvidenceCard: React.FC<AudioEvidenceCardProps> = ({
  audio,
  deviceId,
  isDarkMode = false,
  colors = {},
}) => {
  const [resolvedUrl, setResolvedUrl] = useState<string | null>(null);
  const [resolving, setResolving] = useState(Boolean(audio.audioUrl));

  useEffect(() => {
    let active = true;
    if (!audio.audioUrl) {
      setResolvedUrl(null);
      setResolving(false);
      return;
    }
    setResolving(true);
    resolveIncidentMediaUrl(audio.audioUrl, deviceId ? String(deviceId) : undefined)
      .then((url) => {
        if (active) setResolvedUrl(url);
      })
      .finally(() => {
        if (active) setResolving(false);
      });
    return () => {
      active = false;
    };
  }, [audio.audioUrl, deviceId]);

  const isImpact = String(audio.category || '').toUpperCase() === 'IMPACT';
  const badgeText = isImpact ? 'Tiếng va đập' : 'Kêu cứu / Từ khóa';
  const bg = isDarkMode ? '#0F172A' : '#F8FAFC';
  const border = isDarkMode ? '#334155' : '#E2E8F0';
  const titleColor = isDarkMode ? (colors.textPrimary || '#F8FAFC') : '#0F172A';
  const subColor = isDarkMode ? (colors.textSecondary || '#CBD5E1') : '#475569';
  const webBg = isDarkMode ? '#0F172A' : '#F8FAFC';

  return (
    <View style={[styles.card, { backgroundColor: bg, borderColor: border }]}>
      <View style={styles.header}>
        <Ionicons name="volume-high" size={16} color="#EA580C" />
        <Text style={[styles.title, { color: titleColor }]}>Bằng chứng âm thanh AI</Text>
        <View style={[styles.badge, isImpact ? styles.badgeWarn : styles.badgeDanger]}>
          <Text style={[styles.badgeText, isImpact ? styles.badgeTextWarn : styles.badgeTextDanger]}>
            {badgeText}
          </Text>
        </View>
      </View>

      <Text style={[styles.labelText, { color: subColor }]}>
        Âm thanh nhận diện: <Text style={{ fontWeight: '700', color: titleColor }}>{audio.viLabel}</Text>
      </Text>

      {(audio.transcript || audio.keyword) && (
        <View style={[styles.quoteBox, isDarkMode && styles.quoteBoxDark]}>
          <Ionicons name="chatbubble-ellipses-outline" size={14} color="#EA580C" style={{ marginTop: 2 }} />
          <View style={{ flex: 1 }}>
            <Text style={[styles.quoteText, isDarkMode && { color: '#FED7AA' }]}>
              Từ ngữ thu được: &ldquo;{audio.transcript || audio.keyword}&rdquo;
            </Text>
            {audio.transcript && audio.keyword && audio.transcript !== audio.keyword && (
              <Text style={[styles.keywordSub, { color: subColor }]}>
                Từ khóa khớp: {audio.keyword}
              </Text>
            )}
          </View>
        </View>
      )}

      {resolving ? (
        <View style={styles.loadingRow}>
          <ActivityIndicator size="small" color="#EA580C" />
          <Text style={[styles.loadingText, { color: subColor }]}>Đang tải đoạn âm thanh...</Text>
        </View>
      ) : resolvedUrl ? (
        Platform.OS === 'web' ? (
          <View style={styles.playerWrap}>
            <audio controls src={resolvedUrl} style={{ width: '100%', height: 38 }} />
          </View>
        ) : (
          <View style={[styles.webViewWrap, { borderColor: border }]}>
            <WebView
              source={{
                html: `<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width,initial-scale=1.0"><style>html,body{margin:0;padding:4px 6px;background:${webBg};overflow:hidden;display:flex;align-items:center;height:100%;box-sizing:border-box}audio{width:100%;height:38px}</style></head><body><audio controls playsinline src=${JSON.stringify(resolvedUrl)}></audio></body></html>`,
              }}
              style={{ width: '100%', height: 50, backgroundColor: webBg }}
              allowsInlineMediaPlayback
              mediaPlaybackRequiresUserAction={false}
              scrollEnabled={false}
            />
          </View>
        )
      ) : (
        <Text style={[styles.loadingText, { color: subColor }]}>Không có đoạn ghi âm kèm theo</Text>
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  card: {
    marginTop: 10,
    borderRadius: 12,
    borderWidth: 1,
    padding: 12,
    gap: 8,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  title: {
    fontSize: 13,
    fontWeight: '700',
    flex: 1,
  },
  badge: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 999,
  },
  badgeWarn: { backgroundColor: '#FEF3C7' },
  badgeDanger: { backgroundColor: '#FEE2E2' },
  badgeText: { fontSize: 11, fontWeight: '700' },
  badgeTextWarn: { color: '#B45309' },
  badgeTextDanger: { color: '#B91C1C' },
  labelText: {
    fontSize: 12,
    lineHeight: 18,
  },
  quoteBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 6,
    backgroundColor: '#FFF7ED',
    borderColor: '#FED7AA',
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  quoteBoxDark: {
    backgroundColor: 'rgba(234, 88, 12, 0.12)',
    borderColor: 'rgba(234, 88, 12, 0.35)',
  },
  quoteText: {
    fontSize: 12.5,
    fontWeight: '600',
    color: '#9A3412',
    lineHeight: 18,
  },
  keywordSub: {
    fontSize: 11,
    marginTop: 2,
  },
  loadingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 4,
  },
  loadingText: {
    fontSize: 12,
  },
  playerWrap: {
    marginTop: 2,
  },
  webViewWrap: {
    height: 52,
    borderRadius: 8,
    overflow: 'hidden',
    borderWidth: 1,
  },
});
