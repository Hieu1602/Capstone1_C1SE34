/**
 * TỔNG QUAN FILE: CameraFaceConsentRow.tsx (features/auth/components/profile)
 * - Vai trò: Công tắc tự nguyện cho phép camera trong nhà dùng ảnh đại diện để hiện tên người thân thay vì "Khách" (mặc định tắt).
 * - Nơi sử dụng: `ProfileSettingsAccordion`.
 * - Luồng dữ liệu: Đọc `camera_face_enabled` từ `/users/me`, lưu bằng `usersApi.updateMe`; lưu lỗi thì trả công tắc về trạng thái cũ.
 */

import React, { useEffect, useState } from 'react';
import { StyleSheet, Switch, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { LocalizedText as Text } from '../../../../i18n/LocalizedComponents';
import { usersApi } from '../../../../services/api';
import { useAuthStore } from '../../../../store/useAuthStore';
import { Colors } from '../../../../theme/colors';

/** Hàng cài đặt "Camera nhận ra tôi qua ảnh đại diện". */
export const CameraFaceConsentRow: React.FC<{ isDarkMode: boolean; colors: any }> = ({ isDarkMode, colors }) => {
  const hasAvatar = useAuthStore((state) => Boolean(state.avatarUrl || state.avatar_url));
  /** `null` khi chưa đọc được trạng thái từ máy chủ: khóa công tắc để không hiển thị sai. */
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    usersApi
      .getMe()
      .then((res) => active && setEnabled(res.data?.camera_face_enabled === true))
      .catch(() => active && setFailed(true));
    return () => {
      active = false;
    };
  }, []);

  const toggle = async (next: boolean) => {
    setEnabled(next);
    setSaving(true);
    setFailed(false);
    // Lưu thất bại thì trả công tắc về trạng thái cũ để người dùng không hiểu nhầm về quyền đã cấp.
    try {
      await usersApi.updateMe({ camera_face_enabled: next });
    } catch {
      setEnabled(!next);
      setFailed(true);
    } finally {
      setSaving(false);
    }
  };

  let note = 'Không bắt buộc. Camera hiện tên bạn thay vì "Khách".';
  if (failed) note = 'Không kết nối được máy chủ. Vui lòng thử lại.';
  else if (enabled && !hasAvatar) note = 'Hãy đặt ảnh đại diện rõ mặt để camera nhận ra bạn.';

  return (
    <View style={styles.row}>
      <View style={styles.iconBox}>
        <Ionicons name="scan-outline" size={18} color="#2563EB" />
      </View>
      <View style={styles.body}>
        <Text style={[styles.title, isDarkMode && { color: colors.textPrimary }]}>
          Camera nhận ra tôi qua ảnh đại diện
        </Text>
        <Text style={styles.note}>{note}</Text>
      </View>
      <Switch
        accessibilityLabel="Camera nhận ra tôi qua ảnh đại diện"
        value={enabled === true}
        onValueChange={toggle}
        disabled={enabled === null || saving}
        trackColor={{ false: isDarkMode ? '#334155' : '#CBD5E1', true: '#FDBA74' }}
        thumbColor={enabled ? Colors.primary : '#FFFFFF'}
      />
    </View>
  );
};

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', paddingVertical: 10, gap: 12 },
  iconBox: {
    width: 34,
    height: 34,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#DBEAFE',
  },
  body: { flex: 1 },
  title: { fontSize: 14, fontWeight: '600', color: '#0F172A' },
  note: { fontSize: 11, color: '#64748B', marginTop: 2 },
});
