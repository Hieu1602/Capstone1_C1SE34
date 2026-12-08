/**
 * ============================================================================
 * TỔNG QUAN FILE: AppInfoScreen.tsx (apps/mobile/src/features/home/screens)
 * ============================================================================
 * - Vai trò: Màn hình Thông tin ứng dụng, hotline CSKH 24/7 và Hướng dẫn sử dụng từng thiết bị
 *   (Vòng tay BLE, Camera AI phát hiện ngã, Edge Hub AI) hỗ trợ song ngữ Việt / Anh.
 * - Ai gọi / Nơi sử dụng: Mở từ menu Cài đặt (`SettingsScreen`).
 * - Luồng dữ liệu:
 *   1. Gọi `supportApi.getDocumentation()` để tải tài liệu mới nhất từ backend (có fallback dữ liệu tĩnh).
 *   2. Áp dụng hiệu ứng trượt ngang (`Animated.Value`) khi vào/thoát màn hình và mở trình quay số khi bấm hotline.
 */
// AppInfoScreen.tsx
// Màn hình Thông tin ứng dụng & Hướng dẫn sử dụng thiết bị
// Smart Elderly Care AI (SECA)

import React, { useEffect, useRef } from 'react';
import {
  View,
  StyleSheet,
  TouchableOpacity,
  ScrollView,
  Image,
  Linking,
  Animated,
  Dimensions,
  Platform,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { Colors } from '../../../theme/colors';
import { useTheme } from '../../../store/useThemeStore';
import { LocalizedText as Text } from '../../../i18n/LocalizedComponents';
import { supportApi } from '../../../services/api';
import { useTranslation } from 'react-i18next';
import { handleHeaderBack } from '../../../navigation/navigationHelpers';

/** Bản dịch tiếng Anh dự phòng cho 5 mục hướng dẫn thiết bị khi giao diện chuyển sang ngôn ngữ EN. */
const GUIDE_TRANSLATIONS: Record<string, { title: string; badge: string; description: string; steps: string[] }> = {
  vitals_threshold: {
    title: 'Configure Vital Signs Thresholds & SOS Alerts',
    badge: 'Smart Health',
    description: 'Set minimum/maximum heart rate thresholds, minimum SpO2, and designate emergency family contacts for SOS calls.',
    steps: [
      "Step 1: Go to 'Settings' -> 'Vital Signs & Alert Thresholds'.",
      "Step 2: Adjust heart rate limits (default: Alert if under 60 bpm or over 100 bpm) and SpO2 (under 95%).",
      "Step 3: Enter priority family contact numbers to receive SOS emergency calls and SMS alerts during incidents.",
      "Step 4: Press 'Save Configuration' to sync thresholds down to hardware devices.",
    ],
  },
  chatbot_rag: {
    title: 'Use Medical AI Assistant (Medical Chatbot RAG)',
    badge: 'Gemini AI',
    description: 'Look up fall first-aid instructions, drug interactions, and get answers to elderly healthcare questions.',
    steps: [
      "Step 1: Tap the AI Chatbot icon on the navigation bar or home screen.",
      "Step 2: Ask questions in plain language (e.g., 'How to perform first aid after an elderly fall?', 'What should people with hypertension eat?').",
      "Step 3: Receive professional guidance combined with medical knowledge from trained AI models.",
    ],
  },
  smartband: {
    title: 'Connect Smartband (BLE Band)',
    badge: 'BLE 5.0',
    description: 'Continuously measure heart rate, blood oxygen (SpO2), step count, and body temperature in real time.',
    steps: [
      "Step 1: Turn on Bluetooth on your mobile phone or place the band within 5 meters of the Edge Hub.",
      "Step 2: Open Smart Elderly Care AI app, go to 'Devices' -> Tap (+) 'Add device'.",
      "Step 3: Select 'Vital signs wristband' category, and the system will scan the BLE address (MAC).",
      "Step 4: Select the device (e.g., BLE_BAND_001) and tap 'Pair' to complete.",
    ],
  },
  camera: {
    title: 'Install Fall Detection AI Camera',
    badge: 'AI Vision',
    description: 'Real-time fall incident detection using YOLOv8 Pose Estimation algorithm, fully preserving user privacy.',
    steps: [
      "Step 1: Mount the camera at an elevated position (recommended 2.0m - 2.5m) overlooking main living areas (living room, hallway, bedroom).",
      "Step 2: Connect camera to the same WiFi/LAN network as the Edge Hub AI.",
      "Step 3: In the app, select 'Add AI Camera' and enter the RTSP stream URL (or scan QR code on the camera body).",
      "Step 4: Verify the pose estimation skeleton overlay on the test video stream.",
    ],
  },
  hub: {
    title: 'Setup Central AI Hub (Edge Hub)',
    badge: 'Edge AI',
    description: 'Local processing brain: connects BLE band, receives RTSP camera stream, runs AI inference, and triggers on-premise sirens.',
    steps: [
      "Step 1: Plug the included 5V/3A Type-C power adapter into the Edge Hub.",
      "Step 2: Connect the LAN cable directly to your home WiFi router (or connect via Access Point mode).",
      "Step 3: When the green LED turns solid, open the app to scan the QR code on the bottom of the Edge Hub.",
      "Step 4: Confirm assigning the Hub to your home in the mobile app.",
    ],
  },
};

/**
 * Màn hình hiển thị thông tin đồ án SECA, nút gọi tổng đài hỗ trợ và danh sách thẻ hướng dẫn cài đặt phần cứng.
 */
export default function AppInfoScreen({ navigation, route }: any) {
  const { isDarkMode } = useTheme();
  const { t, i18n } = useTranslation();
  const isEn = i18n.language?.startsWith('en');
  const [docData, setDocData] = React.useState<any>(null);

  // Tải dữ liệu tài liệu hướng dẫn và thông tin ứng dụng từ backend khi mở màn hình.
  React.useEffect(() => {
    supportApi
      .getDocumentation()
      .then((res) => {
        if (res?.data) {
          setDocData(res.data);
        }
      })
      .catch((err) => {
        console.warn('[AppInfoScreen] Không thể tải tài liệu hướng dẫn:', err);
      });
  }, []);

  const screenWidth = Dimensions.get('window').width || 450;
  const translateX = useRef(new Animated.Value(screenWidth)).current;

  // Chạy hiệu ứng trượt ngang từ phải vào màn hình khi khởi tạo giao diện thông tin ứng dụng.
  useEffect(() => {
    translateX.setValue(screenWidth);
    const raf = requestAnimationFrame(() => {
      Animated.timing(translateX, {
        toValue: 0,
        duration: 260,
        useNativeDriver: Platform.OS !== 'web',
      }).start();
    });
    return () => cancelAnimationFrame(raf);
  }, [screenWidth, translateX]);

  // Chạy hiệu ứng trượt đóng màn hình sang phải rồi quay về màn hình trước hoặc trang chủ.
  const handleGoBack = () => {
    Animated.timing(translateX, {
      toValue: screenWidth,
      duration: 200,
      useNativeDriver: Platform.OS !== 'web',
    }).start(() => {
      handleHeaderBack(navigation, route, 'Home', true);
    });
  };

  return (
    <SafeAreaView
      style={[styles.container, isDarkMode && { backgroundColor: '#0B0F19' }]}
      edges={['top']}
    >
      <Animated.View style={{ flex: 1, transform: [{ translateX }] }}>
        <View style={[styles.inner, isDarkMode && { backgroundColor: '#0B0F19' }]}>
        {/* Header hàng trên cùng */}
        <View style={styles.headerRow}>
          <TouchableOpacity
            style={[
              styles.backButton,
              isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' },
            ]}
            onPress={handleGoBack}
            activeOpacity={0.7}
            accessibilityRole="button"
            accessibilityLabel="Quay lại"
          >
            <Ionicons
              name="chevron-back-outline"
              size={24}
              color={isDarkMode ? '#F8FAFC' : Colors.textPrimary}
            />
          </TouchableOpacity>
          <Text style={[styles.headerTitle, isDarkMode && { color: '#F8FAFC' }]}>
            Thông tin ứng dụng
          </Text>
        </View>

        <ScrollView
          showsVerticalScrollIndicator={false}
          contentContainerStyle={styles.scrollContent}
        >
          <View style={styles.appInfoPanel}>
            {/* Logo */}
            <View
              style={[
                styles.appInfoIcon,
                isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' },
              ]}
            >
              <Image
                source={require('../../../../assets/logo.png')}
                style={styles.appInfoLogo}
                resizeMode="contain"
              />
            </View>

            {/* Tên dự án */}
            <Text style={[styles.infoDetailHeading, isDarkMode && { color: '#F8FAFC' }]}>
              {docData?.project_name || 'Smart Elderly Care AI'}
            </Text>

            {/* Phiên bản */}
            <Text style={[styles.appInfoVersion, isDarkMode && { color: '#94A3B8' }]}>
              {isEn
                ? `${docData?.project_code || 'C1SE.34'} • Version ${docData?.version || '1.0.0'}`
                : (docData ? `${docData.project_code} • Phiên bản ${docData.version}` : 'C1SE.34 • Phiên bản 1.0.0')}
            </Text>

            {/* Mô tả đồ án */}
            <Text style={[styles.infoDetailText, isDarkMode && { color: '#94A3B8' }]}>
              {isEn
                ? 'Graduation project C1SE.34 builds a comprehensive technology solution combining Artificial Intelligence (AI) and Internet of Things (IoT) to support families and doctors in monitoring health, automatically detecting falls in real-time, and dispatching emergency alerts for elderly at home.'
                : (docData?.description ||
                  'Đồ án tốt nghiệp C1SE.34 xây dựng giải pháp công nghệ toàn diện kết hợp trí tuệ nhân tạo (AI) và Internet vạn vật (IoT) nhằm hỗ trợ gia đình và bác sĩ theo dõi sức khỏe, tự động phát hiện té ngã thời gian thực và phát tín hiệu cấp cứu kịp thời cho người cao tuổi tại nhà.')}
            </Text>

            {/* Khối Tổng đài CSKH 24/7 */}
            <View
              style={[
                styles.docHotlineCard,
                isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' },
              ]}
            >
              <View style={[styles.docHotlineIconWrap, { backgroundColor: '#EFF6FF' }]}>
                <Ionicons name="headset" size={24} color="#2563EB" />
              </View>
              <View style={{ flex: 1, marginLeft: 12 }}>
                <Text style={[styles.docHotlineTitle, isDarkMode && { color: '#F8FAFC' }]}>
                  {isEn ? '24/7 Technical Support Hotline' : 'Tổng đài hỗ trợ kỹ thuật CSKH 24/7'}
                </Text>
                <Text style={styles.docHotlineSub}>
                  {isEn ? 'Help connecting cameras, bands, and AI hubs' : 'Hỗ trợ kết nối camera, vòng tay, hub AI'}
                </Text>
                <TouchableOpacity
                  style={styles.docHotlineButton}
                  activeOpacity={0.8}
                  onPress={() => Linking.openURL('tel:0898230852')}
                >
                  <Ionicons name="call" size={15} color="#FFFFFF" />
                  <Text style={styles.docHotlineButtonText}>
                    {isEn ? 'Call now: 0898230852' : 'Gọi ngay: 0898230852'}
                  </Text>
                </TouchableOpacity>
              </View>
            </View>

            {/* Danh mục Hướng dẫn sử dụng chi tiết từ Backend */}
            <Text style={[styles.docSectionTitle, isDarkMode && { color: '#F8FAFC' }]}>
              {isEn ? '📖 Device User Guide' : '📖 Hướng dẫn sử dụng thiết bị'}
            </Text>

            {/* Lặp qua danh sách hướng dẫn từ server (hoặc fallback mặc định), áp dụng bản dịch EN nếu đang chọn tiếng Anh */}
            {(docData?.user_guides || [
              {
                id: 'smartband',
                title: 'Kết nối Vòng đeo tay thông minh',
                icon: 'watch-outline',
                badge: 'BLE 5.0',
                description: 'Đo nhịp tim, nồng độ oxy trong máu (SpO2), bước chân và thân nhiệt liên tục theo thời gian thực.',
                steps: [
                  'Bước 1: Bật Bluetooth trên điện thoại di động hoặc đặt vòng tay gần Edge Hub trong phạm vi 5 mét.',
                  'Bước 2: Mở ứng dụng Smart Elderly Care AI, vào mục Thiết bị -> Chọn dấu (+) Thêm thiết bị.',
                  'Bước 3: Chọn danh mục Vòng tay đo sinh hiệu và nhấn Kết nối BLE.',
                ],
              },
              {
                id: 'camera',
                title: 'Cài đặt Camera AI phát hiện té ngã',
                icon: 'videocam-outline',
                badge: 'YOLOv8 AI',
                description: 'Phát hiện sự cố té ngã tức thời bằng mô hình nhận diện tư thế trên Edge Hub AI.',
                steps: [
                  'Bước 1: Lắp camera ở độ cao 2m - 2.5m bao quát phòng khách hoặc phòng ngủ người cao tuổi.',
                  'Bước 2: Kết nối camera vào cùng mạng WiFi / LAN nội bộ với bộ Edge Hub.',
                  'Bước 3: Quét mã QR dán trên thân camera hoặc nhập luồng RTSP vào app.',
                ],
              },
              {
                id: 'hub',
                title: 'Thiết lập bộ Hub AI trung tâm',
                icon: 'hardware-chip-outline',
                badge: 'Edge Hub',
                description: 'Xử lý hình ảnh AI cục bộ không gián đoạn mạng, còi báo động tại chỗ và kết nối đám mây an toàn.',
                steps: [
                  'Bước 1: Cắm nguồn Type-C và cắm dây mạng LAN vào cổng Hub AI.',
                  'Bước 2: Mở app, chọn Quét thiết bị và quét mã QR ở mặt đáy Edge Hub để gán vào nhà.',
                ],
              },
            ]).map((guide: any) => {
              const guideInfo = (isEn && guide.id && GUIDE_TRANSLATIONS[guide.id])
                ? GUIDE_TRANSLATIONS[guide.id]
                : {
                    title: guide.title,
                    badge: guide.badge,
                    description: guide.description,
                    steps: guide.steps,
                  };
              return (
                <View
                  key={guide.id}
                  style={[
                    styles.docGuideCard,
                    isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' },
                  ]}
                >
                  <View style={styles.docGuideHeader}>
                    <View style={styles.docGuideIconBox}>
                      <Ionicons name={guide.icon || 'book-outline'} size={18} color={Colors.primary} />
                    </View>
                    <Text style={[styles.docGuideTitle, isDarkMode && { color: '#F8FAFC' }]}>
                      {guideInfo.title}
                    </Text>
                    <View style={[styles.docGuideBadge, isDarkMode && { backgroundColor: 'rgba(56, 189, 248, 0.14)' }]}>
                      <Text style={[styles.docGuideBadgeText, isDarkMode && { color: '#38BDF8' }]}>{guideInfo.badge}</Text>
                    </View>
                  </View>
                  <Text style={[styles.docGuideDesc, isDarkMode && { color: '#94A3B8' }]}>
                    {guideInfo.description}
                  </Text>
                  <View
                    style={[
                      styles.docGuideStepsWrap,
                      isDarkMode && {
                        backgroundColor: '#0F172A',
                        borderColor: '#334155',
                        borderWidth: 1,
                      },
                    ]}
                  >
                    {guideInfo.steps?.map((step: string, sIdx: number) => (
                      <Text key={sIdx} style={[styles.docGuideStep, isDarkMode && { color: '#CBD5E1' }]}>
                        {step}
                      </Text>
                    ))}
                  </View>
                </View>
              );
            })}

            <Text style={[styles.appInfoCopyright, isDarkMode && { color: '#64748B' }]}>
              {isEn ? '© 2026 Smart Elderly Care AI • Graduation Project C1SE.34' : '© 2026 Smart Elderly Care AI • Đồ án tốt nghiệp C1SE.34'}
            </Text>
          </View>
        </ScrollView>
      </View>
      </Animated.View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#F3F4F6',
  },
  inner: {
    flex: 1,
    backgroundColor: '#F3F4F6',
    paddingHorizontal: 18,
    paddingTop: 12,
    paddingBottom: 24,
  },
  headerRow: {
    position: 'relative',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 10,
    minHeight: 40,
  },
  backButton: {
    position: 'absolute',
    left: 0,
    top: 0,
    height: 40,
    width: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.04,
    shadowRadius: 4,
    elevation: 2,
  },
  headerTitle: {
    fontSize: 18,
    fontWeight: '700',
    color: '#111827',
    textAlign: 'center',
  },
  scrollContent: {
    paddingTop: 8,
    paddingBottom: 32,
  },
  appInfoPanel: {
    alignItems: 'center',
    paddingTop: 10,
  },
  appInfoIcon: {
    width: 88,
    height: 88,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 16,
    borderRadius: 22,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.08,
    shadowRadius: 10,
    elevation: 3,
    padding: 8,
  },
  appInfoLogo: {
    width: '100%',
    height: '100%',
  },
  infoDetailHeading: {
    marginBottom: 6,
    fontSize: 22,
    fontWeight: '800',
    color: '#111827',
    textAlign: 'center',
  },
  appInfoVersion: {
    marginBottom: 16,
    fontSize: 14,
    color: '#64748B',
    textAlign: 'center',
  },
  infoDetailText: {
    marginBottom: 18,
    fontSize: 14,
    lineHeight: 22,
    color: '#475569',
    textAlign: 'left',
  },
  docHotlineCard: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#F8FAFC',
    borderRadius: 16,
    padding: 14,
    marginTop: 8,
    marginBottom: 20,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  docHotlineIconWrap: {
    width: 44,
    height: 44,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  docHotlineTitle: {
    fontSize: 15,
    fontWeight: '700',
    color: '#0F172A',
  },
  docHotlineSub: {
    fontSize: 13,
    color: '#64748B',
    marginTop: 2,
    marginBottom: 8,
  },
  docHotlineButton: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#2563EB',
    paddingVertical: 6,
    paddingHorizontal: 12,
    borderRadius: 10,
    alignSelf: 'flex-start',
    gap: 6,
  },
  docHotlineButtonText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '600',
  },
  docSectionTitle: {
    fontSize: 17,
    fontWeight: '700',
    color: '#0F172A',
    width: '100%',
    textAlign: 'left',
    marginBottom: 12,
  },
  docGuideCard: {
    width: '100%',
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 16,
    marginBottom: 14,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  docGuideHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 8,
    gap: 8,
  },
  docGuideIconBox: {
    width: 32,
    height: 32,
    borderRadius: 8,
    backgroundColor: 'rgba(255, 122, 0, 0.1)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  docGuideTitle: {
    flex: 1,
    fontSize: 15,
    fontWeight: '700',
    color: '#0F172A',
  },
  docGuideBadge: {
    backgroundColor: 'rgba(37, 99, 235, 0.1)',
    paddingVertical: 3,
    paddingHorizontal: 8,
    borderRadius: 8,
  },
  docGuideBadgeText: {
    fontSize: 11,
    fontWeight: '600',
    color: '#2563EB',
  },
  docGuideDesc: {
    fontSize: 13,
    color: '#64748B',
    lineHeight: 18,
    marginBottom: 10,
  },
  docGuideStepsWrap: {
    backgroundColor: 'rgba(241, 245, 249, 0.6)',
    borderRadius: 10,
    padding: 10,
    gap: 6,
  },
  docGuideStep: {
    fontSize: 13,
    color: '#334155',
    lineHeight: 18,
  },
  appInfoCopyright: {
    marginTop: 18,
    marginBottom: 24,
    fontSize: 13,
    color: '#94A3B8',
    textAlign: 'center',
  },
});

