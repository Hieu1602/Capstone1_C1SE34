/**
 * TỔNG QUAN FILE: DoctorProfileSettings.tsx (features/doctor/components/profile)
 * - Vai trò: Hiển thị và xử lý khu vực cài đặt hệ thống trong hồ sơ bác sĩ (thông báo, thiết bị đăng nhập, giao diện tối, chính sách và đăng xuất).
 * - Nơi sử dụng: DoctorProfileScreen.
 * - Luồng dữ liệu: Đọc cấu hình thông báo từ AsyncStorage và danh sách phiên đăng nhập từ `usersApi` -> cập nhật switch/dialog -> đồng bộ lại AsyncStorage hoặc kích hoạt callback đổi theme/mật khẩu/đăng xuất.
 */
import React, { useState, useEffect, useCallback } from 'react';
import { View, Text, TouchableOpacity, Switch, ScrollView } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { usersApi } from '../../../../services/api';
import { doctorProfileStyles as styles, ThemeProps } from './doctorProfile.styles';
import { DialogShell } from './DoctorProfileShells';

/** Props đầu vào cho khu vực cài đặt hồ sơ bác sĩ. */
export interface DoctorProfileSettingsProps extends ThemeProps {
  /** Callback đảo trạng thái giao diện sáng/tối. */
  toggleTheme: () => void;
  /** Callback mở modal đổi mật khẩu tài khoản bác sĩ. */
  onOpenPasswordModal: () => void;
  /** Callback mở hộp thoại xác nhận đăng xuất. */
  onOpenLogoutModal: () => void;
}

/** Danh sách nội dung chính sách bảo mật và tuân thủ dữ liệu y tế. */
const COMPLIANCE_SECTIONS = [
  {
    title: '1. Tiêu chuẩn Dữ liệu Y tế Quốc tế & Bảo mật Đa lớp',
    desc: 'Hệ thống Smart Elderly Care AI tuân thủ nghiêm ngặt các quy chuẩn truyền nhận và lưu trữ bệnh án điện tử quốc tế. Dữ liệu chỉ số sinh hiệu, đơn thuốc điều trị và tiền sử bệnh lý của người cao tuổi đều được mã hóa đầu cuối bảo mật tuyệt đối bằng thuật toán chuẩn AES-256.',
  },
  {
    title: '2. Cam kết Bảo mật Thông tin Bệnh nhân của Bác sĩ',
    desc: 'Bác sĩ gia đình có nghĩa vụ bảo mật toàn diện thông tin cá nhân, hồ sơ bệnh án và hình ảnh giám sát của người cao tuổi. Mọi hành vi sao chép, chụp màn hình hoặc chia sẻ dữ liệu y tế ra bên ngoài khi chưa có sự đồng ý của gia đình đều vi phạm Luật Khám bệnh, chữa bệnh.',
  },
  {
    title: '3. Nhật ký Kiểm toán & Giám sát Truy cập An toàn',
    desc: 'Mọi thao tác tra cứu hồ sơ, kê đơn thuốc, cập nhật chỉ số sức khỏe của Bác sĩ đều được hệ thống ghi nhận lịch sử kiểm toán tự động, phục vụ công tác thanh tra chuyên môn y tế và đối soát định kỳ.',
  },
];

/**
 * Component cài đặt hệ thống của bác sĩ: bật/tắt thông báo cảnh báo, xem thiết bị đăng nhập, đổi giao diện tối và mở khóa/đăng xuất.
 */
export const DoctorProfileSettings: React.FC<DoctorProfileSettingsProps> = ({
  isDarkMode,
  toggleTheme,
  onOpenPasswordModal,
  onOpenLogoutModal,
  colors,
}) => {
  const [notifVisible, setNotifVisible] = useState(false);
  const [notifyAppt, setNotifyAppt] = useState(true);
  const [notifyEmergency, setNotifyEmergency] = useState(true);
  const [notifyFallAlert, setNotifyFallAlert] = useState(true);
  const [complianceVisible, setComplianceVisible] = useState(false);
  const [devicesVisible, setDevicesVisible] = useState(false);
  const [terminals, setTerminals] = useState<any[]>([]);

  // Nạp cấu hình bật tắt thông báo khẩn cấp, cảnh báo ngã và lịch khám đã lưu từ AsyncStorage khi mở trang.
  useEffect(() => {
    Promise.all([
      AsyncStorage.getItem('@doctor_notify_emergency'),
      AsyncStorage.getItem('@doctor_notify_fall_alert'),
      AsyncStorage.getItem('@doctor_notify_appt'),
    ])
      .then(([em, fall, appt]) => {
        if (em !== null) setNotifyEmergency(em === 'true');
        if (fall !== null) setNotifyFallAlert(fall === 'true');
        if (appt !== null) setNotifyAppt(appt === 'true');
      })
      .catch(() => {});
  }, []);

  /**
   * Cập nhật tùy chọn nhận thông báo khẩn cấp và lưu xuống AsyncStorage.
   * @param val Trạng thái bật (`true`) hoặc tắt (`false`).
   */
  const handleToggleEmergency = (val: boolean) => {
    setNotifyEmergency(val);
    AsyncStorage.setItem('@doctor_notify_emergency', String(val)).catch(() => {});
  };
  /**
   * Cập nhật tùy chọn nhận cảnh báo phát hiện té ngã và lưu xuống AsyncStorage.
   * @param val Trạng thái bật (`true`) hoặc tắt (`false`).
   */
  const handleToggleFallAlert = (val: boolean) => {
    setNotifyFallAlert(val);
    AsyncStorage.setItem('@doctor_notify_fall_alert', String(val)).catch(() => {});
  };
  /**
   * Cập nhật tùy chọn nhận nhắc lịch khám và lưu xuống AsyncStorage.
   * @param val Trạng thái bật (`true`) hoặc tắt (`false`).
   */
  const handleToggleAppt = (val: boolean) => {
    setNotifyAppt(val);
    AsyncStorage.setItem('@doctor_notify_appt', String(val)).catch(() => {});
  };

  /** Tải danh sách thiết bị đang đăng nhập tài khoản bác sĩ từ API quản lý phiên. */
  const loadTerminals = useCallback(async () => {
    // Gọi API lấy danh sách thiết bị đang đăng nhập và âm thầm bỏ qua lỗi mạng để không gián đoạn cài đặt.
    try {
      const res = await usersApi.getTerminals();
      if (Array.isArray(res.data)) setTerminals(res.data);
    } catch {}
  }, []);

  // Tự động tải danh sách thiết bị đã đăng nhập của bác sĩ khi khởi tạo màn hình cài đặt.
  useEffect(() => {
    loadTerminals();
  }, [loadTerminals]);

  const cardSurface = { backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF', borderColor: isDarkMode ? '#334155' : '#E2E8F0' };
  const mutedText = isDarkMode ? '#94A3B8' : '#64748B';
  const dividerColor = isDarkMode ? '#334155' : '#F1F5F9';
  const hasWeb = terminals.some((t) => t.device_type === 'desktop');

  const menuActions = [
    { icon: 'laptop-outline' as const, bg: '#6366F1', title: 'Thiết bị đang đăng nhập (Web & App)', sub: hasWeb ? 'Đang mở trên cả Điện thoại & Máy tính (Web)' : 'Đang mở trên Ứng dụng Điện thoại', onPress: () => { setDevicesVisible(true); loadTerminals(); } },
    { icon: 'key' as const, bg: '#0284C7', title: 'Đổi mật khẩu', sub: 'Bảo mật tài khoản đăng nhập', onPress: onOpenPasswordModal },
    { icon: 'notifications' as const, bg: '#F59E0B', title: 'Cài đặt thông báo', sub: 'Thông báo sinh hiệu, sự cố & nhắc lịch khám', onPress: () => setNotifVisible(true) },
    { icon: 'shield-checkmark' as const, bg: '#10B981', title: 'Chính sách & Bảo mật dữ liệu', sub: 'Tiêu chuẩn an toàn hồ sơ bệnh án', onPress: () => setComplianceVisible(true) },
  ];

  const switches = [
    { title: 'Thông báo sinh hiệu bất thường', sub: 'Hiển thị thông báo khi nhịp tim hoặc SpO2 của bệnh nhân vượt ngưỡng an toàn', val: notifyEmergency, onChange: handleToggleEmergency },
    { title: 'Thông báo sự cố khẩn cấp (Té ngã / SOS)', sub: 'Hiển thị thông báo ưu tiên khi phát hiện té ngã hoặc bệnh nhân nhấn SOS', val: notifyFallAlert, onChange: handleToggleFallAlert },
    { title: 'Nhắc lịch khám định kỳ', sub: 'Gửi thông báo nhắc trước giờ thăm khám (24h & 2h)', val: notifyAppt, onChange: handleToggleAppt, noBorder: true },
  ];

  return (
    <View style={{ marginBottom: 28 }}>
      <Text style={[styles.groupTitle, { color: mutedText }]}>CÀI ĐẶT HỆ THỐNG</Text>

      <View style={[styles.settingsCardGroup, cardSurface]}>
        {menuActions.map((item) => (
          <React.Fragment key={item.title}>
            <TouchableOpacity style={styles.settingsRow} activeOpacity={0.7} onPress={item.onPress}>
              <View style={[styles.settingsIconCircle, { backgroundColor: item.bg }]}>
                <Ionicons name={item.icon} size={17} color="#FFFFFF" />
              </View>
              <View style={styles.settingsRowContent}>
                <Text style={[styles.settingsRowTitle, { color: colors.textPrimary }]}>{item.title}</Text>
                <Text style={[styles.settingsRowSub, { color: mutedText }]}>{item.sub}</Text>
              </View>
              <Ionicons name="chevron-forward" size={18} color={isDarkMode ? '#64748B' : '#94A3B8'} />
            </TouchableOpacity>
            <View style={[styles.rowDivider, { backgroundColor: dividerColor }]} />
          </React.Fragment>
        ))}

        <View style={styles.settingsRow}>
          <View style={[styles.settingsIconCircle, { backgroundColor: '#2563EB' }]}>
            <Ionicons name="moon" size={17} color="#FFFFFF" />
          </View>
          <View style={styles.settingsRowContent}>
            <Text style={[styles.settingsRowTitle, { color: colors.textPrimary }]}>Chế độ nền tối</Text>
            <Text style={[styles.settingsRowSub, { color: mutedText }]}>Tối ưu thị giác khi trực ca đêm</Text>
          </View>
          <Switch value={isDarkMode} onValueChange={toggleTheme} trackColor={{ false: isDarkMode ? '#334155' : '#CBD5E1', true: '#2563EB' }} thumbColor="#FFFFFF" {...({ activeThumbColor: '#FFFFFF', activeTrackColor: '#2563EB' } as any)} />
        </View>
      </View>

      <View style={{ marginTop: 20 }}>
        <TouchableOpacity style={[styles.nativeLogoutCard, cardSurface]} onPress={onOpenLogoutModal} activeOpacity={0.75}>
          <Ionicons name="log-out-outline" size={20} color="#DC2626" style={{ marginRight: 8 }} />
          <Text style={styles.nativeLogoutText}>Đăng xuất khỏi tài khoản</Text>
        </TouchableOpacity>
      </View>

      <View style={styles.appFooter}>
        <Text style={[styles.appFooterVersion, { color: isDarkMode ? '#64748B' : '#94A3B8' }]}>Phiên bản Bác sĩ 2.4.0 • Build 2026</Text>
        <Text style={[styles.appFooterOrg, { color: isDarkMode ? '#475569' : '#CBD5E1' }]}>Smart Elderly Care AI Platform</Text>
      </View>

      <DialogShell visible={notifVisible} onClose={() => setNotifVisible(false)} icon="notifications" iconBg="#F59E0B" title="Cài đặt thông báo" isDarkMode={isDarkMode} colors={colors}>
        <View style={{ marginBottom: 18 }}>
          {switches.map((sw) => (
            <View key={sw.title} style={[styles.switchRow, sw.noBorder && { borderBottomWidth: 0 }]}>
              <View style={{ flex: 1, paddingRight: 12 }}>
                <Text style={[styles.switchTitle, { color: colors.textPrimary }]}>{sw.title}</Text>
                <Text style={[styles.switchSub, { color: mutedText }]}>{sw.sub}</Text>
              </View>
              <Switch value={sw.val} onValueChange={sw.onChange} trackColor={{ false: '#CBD5E1', true: '#2563EB' }} thumbColor="#FFFFFF" {...({ activeThumbColor: '#FFFFFF', activeTrackColor: '#2563EB' } as any)} />
            </View>
          ))}
        </View>
        <TouchableOpacity style={styles.btnPrimary} onPress={() => setNotifVisible(false)} activeOpacity={0.85}>
          <Text style={styles.btnPrimaryText}>Lưu cài đặt</Text>
        </TouchableOpacity>
      </DialogShell>

      <DialogShell visible={complianceVisible} onClose={() => setComplianceVisible(false)} icon="shield-checkmark" iconBg="#10B981" title="Chính sách bảo mật dữ liệu" maxHeight="80%" isDarkMode={isDarkMode} colors={colors}>
        <ScrollView showsVerticalScrollIndicator={false} style={{ marginBottom: 16 }}>
          {COMPLIANCE_SECTIONS.map((item, idx) => (
            <View key={idx} style={{ marginBottom: 14 }}>
              <Text style={[styles.complianceSectionTitle, { color: colors.textPrimary }]}>{item.title}</Text>
              <Text style={[styles.complianceParagraph, { color: isDarkMode ? '#94A3B8' : '#475569' }]}>{item.desc}</Text>
            </View>
          ))}
        </ScrollView>
        <TouchableOpacity style={styles.btnPrimary} onPress={() => setComplianceVisible(false)}>
          <Text style={styles.btnPrimaryText}>Đã hiểu & Đồng ý</Text>
        </TouchableOpacity>
      </DialogShell>

      <DialogShell visible={devicesVisible} onClose={() => setDevicesVisible(false)} icon="laptop-outline" iconBg="#6366F1" title="Thiết bị Bác sĩ đang mở" maxHeight="80%" isDarkMode={isDarkMode} colors={colors}>
        <ScrollView showsVerticalScrollIndicator={false} style={{ marginBottom: 14 }}>
          {terminals.map((t) => {
            const isDesktop = t.device_type === 'desktop';
            return (
              <View key={String(t.id)} style={[styles.switchRow, { alignItems: 'flex-start' }]}>
                <View style={[styles.settingsIconCircle, { backgroundColor: isDesktop ? '#2563EB' : '#10B981', width: 34, height: 34, marginRight: 10 }]}>
                  <Ionicons name={isDesktop ? 'desktop-outline' : 'phone-portrait-outline'} size={17} color="#FFFFFF" />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={[styles.switchTitle, { color: colors.textPrimary }]}>
                    {t.device_name || (isDesktop ? 'Cổng Web Bác sĩ — Máy tính' : 'Ứng dụng SECA — Điện thoại')}
                  </Text>
                  <Text style={[styles.switchSub, { color: mutedText }]}>
                    {t.browser || (isDesktop ? 'Doctor Web Portal' : 'SECA Mobile App')} • {t.location || 'Đà Nẵng, VN'}
                  </Text>
                  <Text style={{ fontSize: 11, fontWeight: '700', color: t.is_current ? '#2563EB' : '#10B981', marginTop: 3 }}>
                    {t.is_current ? '● Đang mở trên thiết bị này' : '● Đang trực tuyến song song'}
                  </Text>
                </View>
                {!t.is_current && (
                  <TouchableOpacity
                    onPress={async () => {
                      await usersApi.deleteTerminal(String(t.id)).catch(() => {});
                      loadTerminals();
                    }}
                    style={{ padding: 6 }}
                  >
                    <Ionicons name="trash-outline" size={18} color="#EF4444" />
                  </TouchableOpacity>
                )}
              </View>
            );
          })}
        </ScrollView>
        <TouchableOpacity style={styles.btnPrimary} onPress={() => setDevicesVisible(false)}>
          <Text style={styles.btnPrimaryText}>Đóng</Text>
        </TouchableOpacity>
      </DialogShell>
    </View>
  );
};
