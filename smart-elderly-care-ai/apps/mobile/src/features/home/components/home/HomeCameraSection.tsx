/**
 * ============================================================================
 * TỔNG QUAN FILE: HomeCameraSection.tsx (apps/mobile/src/features/home/components/home/)
 * ============================================================================
 * - Vai trò: Vẽ khối "Camera an ninh" trên màn hình Trang chủ (HomeScreen).
 * - Có 3 trạng thái hiển thị tùy theo quyền & thiết bị của căn nhà:
 *   1) Bị khóa quyền -> Hiện thẻ thông báo Chủ hộ đã tắt quyền xem camera.
 *   2) Có quyền & có camera -> Hiện thanh "Nhiều chế độ xem" + 1 thẻ camera (hoặc carousel lướt ngang nhiều camera).
 *   3) Có quyền nhưng chưa gắn camera -> Hiện thẻ hướng dẫn thêm camera.
 * ============================================================================
 */
import React from 'react';
import { View, StyleSheet, TouchableOpacity, ScrollView } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { LocalizedText as Text } from '../../../../i18n/LocalizedComponents';
import { Colors, Shadows } from '../../../../theme/colors';
import { HomeCameraCard } from '../HomeCameraCard';

/** Đầu vào (Props) mà HomeScreen truyền cho khu vực Camera */
interface HomeCameraSectionProps {
  /** True nếu tài khoản bị Chủ hộ tắt quyền xem camera */
  isCameraExplicitlyBlocked: boolean;
  /** True nếu tài khoản đã liên kết vào 1 căn nhà */
  hasLinkedHouse: boolean;
  /** True nếu tài khoản được phép xem camera */
  canViewCamera: boolean;
  /** True nếu nhà đã có ít nhất 1 camera hợp lệ */
  hasValidCamera: boolean;
  /** Danh sách camera hiển thị trên Trang chủ */
  effectiveCameraList: any[];
  /** Chiều rộng mỗi thẻ camera khi cuộn ngang */
  cardWidth: number;
  /** Chỉ số camera đang được lướt tới trong carousel */
  activeCamIndex: number;
  /** Cập nhật chỉ số camera đang xem khi lướt ngang */
  setActiveCamIndex: (idx: number) => void;
  /** Thông tin căn nhà hiện tại */
  house: any;
  /** Bật/tắt chế độ nền tối */
  isDarkMode: boolean;
  /** Bộ màu hiện tại */
  colors: any;
  /** Đối tượng điều hướng React Navigation */
  navigation: any;
  /** True nếu là Chủ hộ hoặc Admin -> cho phép hiện nút "Thêm Camera an ninh" */
  isOwnerOrAdmin: boolean;
  /** True nếu có quyền quản lý thiết bị */
  canManageDevices: boolean;
  /** True nếu đang bật micro đàm thoại 2 chiều */
  isMicSpeaking: boolean;
  /** Mở màn hình xem nhiều camera cùng lúc */
  onMultiView: () => void;
  /** Bật/tắt chế độ che riêng tư */
  onTogglePrivacyMode: () => void;
  /** Xử lý khi bấm nút micro đàm thoại */
  onMicPress: () => void;
  /** Bật/tắt chế độ AI bảo vệ phát hiện ngã */
  onToggleAIProtect: () => void;
}

/**
 * Component HomeCameraSection: Tự chọn giao diện camera phù hợp với quyền và số camera của nhà.
 * - Đầu vào: quyền xem/quản lý camera, danh sách `effectiveCameraList` và các callback điều khiển.
 * - Đầu ra: Khối thẻ Camera (bị khóa / xem đơn / carousel nhiều cam / chưa có camera) hoặc `null`.
 */
export const HomeCameraSection: React.FC<HomeCameraSectionProps> = ({
  isCameraExplicitlyBlocked,
  hasLinkedHouse,
  canViewCamera,
  hasValidCamera,
  effectiveCameraList,
  cardWidth,
  activeCamIndex,
  setActiveCamIndex,
  house,
  isDarkMode,
  colors,
  navigation,
  isOwnerOrAdmin,
  canManageDevices,
  isMicSpeaking,
  onMultiView,
  onTogglePrivacyMode,
  onMicPress,
  onToggleAIProtect,
}) => {
  // Trường hợp tài khoản bị chủ hộ khóa quyền xem camera
  if (isCameraExplicitlyBlocked && hasLinkedHouse) {
    return (
      <View
        style={[
          styles.cameraBlockedCard,
          { backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF', borderColor: isDarkMode ? '#334155' : '#E2E8F0' },
        ]}
      >
        <View style={styles.cameraBlockedIconBox}>
          <Ionicons name="videocam-off" size={32} color="#EF4444" />
        </View>
        <Text style={[styles.cameraBlockedTitle, { color: colors.textPrimary }]}>
          Camera an ninh đã bị khóa
        </Text>
        <Text style={[styles.cameraBlockedDesc, { color: colors.textSecondary }]}>
          Chủ hộ đã tắt quyền giám sát camera an ninh đối với tài khoản này. Vui lòng liên hệ Chủ hộ để được cấp quyền theo dõi.
        </Text>
        <View style={[styles.cameraBlockedBadge, isDarkMode && { backgroundColor: '#334155' }]}>
          <Ionicons name="lock-closed" size={13} color="#94A3B8" />
          <Text style={[styles.cameraBlockedBadgeText, isDarkMode && { color: '#94A3B8' }]}>
            Chưa được cấp quyền xem camera
          </Text>
        </View>
      </View>
    );
  }

  // Trường hợp có quyền xem và đã có camera hợp lệ: hiển thị 1 thẻ hoặc carousel nhiều camera
  if (canViewCamera && hasValidCamera) {
    return (
      <>
        <TouchableOpacity
          style={[styles.multiViewCard, isDarkMode && { backgroundColor: colors.card, borderColor: colors.border }]}
          onPress={onMultiView}
          activeOpacity={0.9}
        >
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <Text style={[styles.multiViewText, isDarkMode && { color: colors.textPrimary }]}>Nhiều chế độ xem</Text>
            {effectiveCameraList.length > 1 && (
              <View style={styles.camCountBadge}>
                <Text style={styles.camCountBadgeText}>{effectiveCameraList.length} camera</Text>
              </View>
            )}
          </View>
          <View style={styles.playCircleBtn}>
            <Ionicons name="play" size={14} color={Colors.primary} style={{ marginLeft: 2 }} />
          </View>
        </TouchableOpacity>

        {effectiveCameraList.length === 1 ? (
          <HomeCameraCard
            cameraDisplayName={effectiveCameraList[0].name}
            camera={effectiveCameraList[0]}
            house={house}
            isDarkMode={isDarkMode}
            colors={colors}
            navigation={navigation}
            handleTogglePrivacyMode={onTogglePrivacyMode}
            handleMicPress={onMicPress}
            isMicSpeaking={isMicSpeaking}
            handleToggleAIProtect={onToggleAIProtect}
          />
        ) : (
          <View style={{ marginBottom: 16 }}>
            <ScrollView
              horizontal
              pagingEnabled
              showsHorizontalScrollIndicator={false}
              decelerationRate="fast"
              snapToInterval={cardWidth + 12}
              snapToAlignment="center"
              contentContainerStyle={{ gap: 12 }}
              onScroll={(e) => {
                const x = e.nativeEvent.contentOffset.x;
                const idx = Math.round(x / (cardWidth + 12));
                if (idx !== activeCamIndex && idx >= 0 && idx < effectiveCameraList.length) {
                  setActiveCamIndex(idx);
                }
              }}
              scrollEventThrottle={16}
            >
              {effectiveCameraList.map((cam, idx) => (
                <View key={cam.id || `cam-${idx}`} style={{ width: cardWidth }}>
                  <HomeCameraCard
                    cameraDisplayName={cam.name}
                    camera={cam}
                    house={house}
                    isDarkMode={isDarkMode}
                    colors={colors}
                    navigation={navigation}
                    handleTogglePrivacyMode={onTogglePrivacyMode}
                    handleMicPress={() => {
                      navigation.navigate('CameraDetail', {
                        cameraId: cam.id,
                        cameraName: cam.name,
                        room: cam.room || 'Phòng khách',
                        streamUrl: cam.streamUrl,
                      });
                    }}
                    isMicSpeaking={isMicSpeaking}
                    handleToggleAIProtect={onToggleAIProtect}
                  />
                </View>
              ))}
            </ScrollView>

            <View style={styles.carouselDotsRow}>
              {effectiveCameraList.map((_, idx) => (
                <View
                  key={`dot-${idx}`}
                  style={[
                    styles.carouselDot,
                    idx === activeCamIndex
                      ? [styles.carouselDotActive, { backgroundColor: Colors.primary }]
                      : [styles.carouselDotInactive, { backgroundColor: isDarkMode ? '#475569' : '#CBD5E1' }],
                  ]}
                />
              ))}
            </View>
          </View>
        )}
      </>
    );
  }

  // Trường hợp có quyền xem nhưng ngôi nhà chưa kết nối camera nào
  if (canViewCamera && hasLinkedHouse) {
    return (
      <View
        style={[
          styles.cameraBlockedCard,
          { backgroundColor: isDarkMode ? '#1E293B' : '#FFFFFF', borderColor: isDarkMode ? '#334155' : '#E2E8F0' },
        ]}
      >
        <View style={[styles.cameraBlockedIconBox, { backgroundColor: isDarkMode ? '#334155' : '#F1F5F9' }]}>
          <Ionicons name="videocam-outline" size={32} color="#64748B" />
        </View>
        <Text style={[styles.cameraBlockedTitle, { color: colors.textPrimary }]}>
          Chưa kết nối Camera an ninh
        </Text>
        <Text style={[styles.cameraBlockedDesc, { color: colors.textSecondary }]}>
          {isOwnerOrAdmin
            ? 'Ngôi nhà chưa có camera an ninh. Vui lòng thêm camera để bắt đầu theo dõi bảo vệ.'
            : 'Ngôi nhà hiện chưa kết nối camera an ninh. Khi Chủ hộ kết nối camera, bạn sẽ có thể theo dõi trực tiếp tại đây.'}
        </Text>
        {isOwnerOrAdmin && canManageDevices && (
          <TouchableOpacity
            style={[styles.cameraBlockedBadge, { backgroundColor: Colors.primary, marginTop: 8 }]}
            onPress={() => navigation.navigate('Devices')}
          >
            <Ionicons name="add" size={14} color="#FFFFFF" />
            <Text style={[styles.cameraBlockedBadgeText, { color: '#FFFFFF', fontWeight: '700' }]}>
              Thêm Camera an ninh
            </Text>
          </TouchableOpacity>
        )}
      </View>
    );
  }

  return null;
};

// Nhóm style cho thẻ chế độ nhiều màn hình, chỉ báo carousel và thẻ trạng thái camera
const styles = StyleSheet.create({
  multiViewCard: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: Colors.surface,
    borderRadius: 18,
    paddingHorizontal: 18,
    paddingVertical: 14,
    marginBottom: 16,
    ...Shadows.card,
  },
  multiViewText: { fontSize: 15, fontWeight: '700', color: Colors.textPrimary },
  camCountBadge: {
    backgroundColor: '#FFF7ED',
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 10,
    borderWidth: 0.8,
    borderColor: '#FED7AA',
  },
  camCountBadgeText: { fontSize: 11, fontWeight: '700', color: Colors.primary },
  playCircleBtn: { width: 32, height: 32, borderRadius: 16, backgroundColor: '#FFF7ED', alignItems: 'center', justifyContent: 'center' },
  carouselDotsRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, marginTop: -4, marginBottom: 8 },
  carouselDot: { height: 6, borderRadius: 3 },
  carouselDotActive: { width: 20 },
  carouselDotInactive: { width: 6 },
  cameraBlockedCard: {
    borderRadius: 20,
    padding: 24,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 16,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.05,
    shadowRadius: 8,
    elevation: 2,
  },
  cameraBlockedIconBox: {
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: '#FEE2E2',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 14,
  },
  cameraBlockedTitle: { fontSize: 16, fontWeight: '800', marginBottom: 6, textAlign: 'center' },
  cameraBlockedDesc: { fontSize: 13, lineHeight: 18, textAlign: 'center', paddingHorizontal: 12, marginBottom: 14 },
  cameraBlockedBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#F1F5F9',
    paddingVertical: 6,
    paddingHorizontal: 12,
    borderRadius: 12,
  },
  cameraBlockedBadgeText: { fontSize: 12, color: '#64748B', fontWeight: '600' },
});
