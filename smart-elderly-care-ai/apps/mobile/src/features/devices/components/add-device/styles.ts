/**
 * ============================================================================
 * TỔNG QUAN FILE: styles.ts (apps/mobile/src/features/devices/components/add-device)
 * ============================================================================
 * - Vai trò: Kho `StyleSheet` nền sáng (`baseStyles`) dùng chung cho toàn bộ
 *   luồng Wizard Thêm Thiết bị Mới (Camera RTSP/ONVIF, Camera SoftAP,
 *   Vòng đeo tay Bluetooth BLE và cảm biến IoT khác).
 * - Ai gọi / Nơi sử dụng:
 *   + Tái xuất qua `add-device/index.ts`.
 *   + `AddDeviceScreen.tsx` import `baseStyles`, chuyển đổi qua `createThemeStyles(baseStyles, isDarkMode, colors)`
 *     để hỗ trợ tự động chế độ Sáng/Tối, sau đó truyền prop `styles` xuống các component bước con:
 *     `StepCategorySelect`, `StepCameraFlow`, `StepCameraRtspConfig`, `StepCameraSearching`,
 *     `StepWatchFlow`, `StepBleScanAndPairing`, `StepOtherSensors`, `StepSetupSuccess`, `AddDeviceModals`.
 * - Luồng dữ liệu / Cách hoạt động:
 *   + Mọi màu sáng (`#FFF`, `#F8FAFC`, `#F1F5F9`, `#0F172A`, ...) được `createThemeStyles`
 *     trong `useThemeStore.ts` ánh xạ sang bảng màu tối khi `isDarkMode = true`,
 *     còn kích thước, khoảng cách, bo góc và bố cục flex được giữ nguyên.
 * ============================================================================
 */
// src/features/devices/components/add-device/styles.ts
// Bộ StyleSheet dùng chung cho các bước thêm thiết bị (Camera, Smartband BLE) trên Mobile App
import { StyleSheet, Platform } from 'react-native';

export const baseStyles = StyleSheet.create({
  // ---- 1. Khung màn hình chính, Header điều hướng & Thanh tiến trình Wizard ----
  safeArea: {
    flex: 1,
    backgroundColor: '#F8FAFC',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 12,
    backgroundColor: '#FFF',
    borderBottomWidth: 1,
    borderBottomColor: '#F1F5F9',
  },
  backButton: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: '#F1F5F9',
    alignItems: 'center',
    justifyContent: 'center',
  },
  closeButton: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: '#F1F5F9',
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTitleContainer: {
    flex: 1,
    alignItems: 'center',
  },
  headerTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: '#0F172A',
  },
  headerSubtitle: {
    fontSize: 12,
    color: '#64748B',
    marginTop: 2,
  },
  progressBarWrapper: {
    height: 4,
    backgroundColor: '#E2E8F0',
    width: '100%',
  },
  // Phần thanh tiến trình được tô màu cam theo tỷ lệ bước hiện tại (`width: '...%'`)
  progressBarFill: {
    height: '100%',
    backgroundColor: '#EA580C',
  },
  scrollContent: {
    padding: 16,
    paddingBottom: 40,
  },

  // ---- 2. Tiêu đề và mô tả mở đầu của từng bước thiết lập ----
  // Step headers
  stepHeaderTitle: {
    fontSize: 20,
    fontWeight: '800',
    color: '#0F172A',
    marginBottom: 6,
  },
  stepHeaderDesc: {
    fontSize: 13,
    color: '#64748B',
    lineHeight: 18,
    marginBottom: 16,
  },

  // ---- 3. Thẻ chọn loại thiết bị chính (Camera AI / Đồng hồ thông minh) ----
  // Category Cards
  categoryCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FFF',
    borderRadius: 16,
    padding: 16,
    marginBottom: 12,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    elevation: 2,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.05,
    shadowRadius: 3,
  },
  categoryIconBox: {
    width: 54,
    height: 54,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  categoryInfo: {
    flex: 1,
    marginLeft: 14,
    marginRight: 8,
  },
  categoryBadgeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 4,
  },
  categoryName: {
    fontSize: 16,
    fontWeight: '700',
    color: '#0F172A',
    marginRight: 8,
  },
  protoBadge: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
  },
  protoBadgeText: {
    fontSize: 10,
    fontWeight: '700',
  },
  categoryDesc: {
    fontSize: 12,
    color: '#64748B',
    lineHeight: 16,
  },

  // ---- 4. Thẻ chọn dòng máy/giao thức (RTSP/ONVIF, SoftAP) & banner cảnh báo ----
  // Model Cards
  modelCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FFF',
    borderRadius: 14,
    padding: 14,
    marginBottom: 10,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  modelCardActive: {
    borderColor: '#EA580C',
    backgroundColor: '#FFFBF7',
  },
  modelIconBox: {
    width: 44,
    height: 44,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 12,
  },
  modelHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 3,
  },
  modelTitle: {
    fontSize: 15,
    fontWeight: '700',
    color: '#0F172A',
  },
  modelDesc: {
    fontSize: 12,
    color: '#64748B',
    lineHeight: 16,
  },
  activeTag: {
    backgroundColor: '#FFEDD5',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
  },
  activeTagText: {
    fontSize: 10,
    fontWeight: '700',
    color: '#EA580C',
  },
  protocolCheckBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#F0F9FF',
    borderWidth: 1,
    borderColor: '#BAE6FD',
    borderRadius: 10,
    padding: 10,
    marginTop: 8,
  },
  protocolCheckText: {
    fontSize: 12,
    color: '#0369A1',
    marginLeft: 8,
    flex: 1,
  },

  // ---- 5. Minh họa trực quan thiết bị & cụm đèn LED chỉ báo trạng thái ----
  // Visual Graphic Guides
  guideContainer: {
    alignItems: 'center',
    paddingVertical: 8,
    width: '100%',
    alignSelf: 'stretch',
  },
  visualGraphicBox: {
    width: 110,
    height: 110,
    borderRadius: 55,
    backgroundColor: '#FFF7ED',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 16,
    elevation: 3,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.08,
    shadowRadius: 4,
  },
  ledIndicatorRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: 6,
  },
  ledDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    marginRight: 4,
  },
  ledRed: {
    backgroundColor: '#EF4444',
  },
  ledGreen: {
    backgroundColor: '#10B981',
  },
  ledText: {
    fontSize: 10,
    fontWeight: '700',
    color: '#64748B',
    marginLeft: 2,
  },
  guideMainTitle: {
    fontSize: 19,
    fontWeight: '800',
    color: '#0F172A',
    marginBottom: 6,
    textAlign: 'center',
  },
  guideSubtitle: {
    fontSize: 13,
    color: '#64748B',
    textAlign: 'center',
    marginBottom: 20,
    paddingHorizontal: 16,
  },

  // ---- 6. Danh sách hướng dẫn thao tác từng bước & khung mẹo nhỏ ----
  // Instructions
  instructionsList: {
    width: '100%',
    backgroundColor: '#FFF',
    borderRadius: 14,
    padding: 16,
    marginBottom: 16,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  instItem: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    marginBottom: 14,
  },
  instNumber: {
    width: 24,
    height: 24,
    borderRadius: 12,
    backgroundColor: '#EA580C',
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 10,
    marginTop: 2,
  },
  instNumberText: {
    color: '#FFF',
    fontSize: 12,
    fontWeight: '700',
  },
  instText: {
    fontSize: 13,
    color: '#334155',
    flex: 1,
    lineHeight: 19,
  },
  tipBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    backgroundColor: '#F0F9FF',
    borderRadius: 10,
    padding: 12,
    borderWidth: 1,
    borderColor: '#BAE6FD',
    marginBottom: 20,
    width: '100%',
  },
  tipText: {
    fontSize: 12,
    color: '#0369A1',
    marginLeft: 8,
    flex: 1,
    lineHeight: 17,
  },

  // ---- 7. Nút bấm hành động chính toàn chiều rộng ----
  // Buttons
  primaryActionButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#EA580C',
    borderRadius: 14,
    paddingVertical: 14,
    paddingHorizontal: 20,
    width: '100%',
    alignSelf: 'stretch',
    elevation: 2,
  },
  primaryActionButtonText: {
    fontSize: 15,
    fontWeight: '700',
    color: '#FFF',
    marginRight: 8,
  },

  // ---- 8. Thẻ Form nhập thông tin Wi-Fi / RTSP và công tắc tùy chọn ----
  // Form Cards
  formCard: {
    backgroundColor: '#FFF',
    borderRadius: 14,
    padding: 16,
    marginBottom: 16,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  formSectionTitle: {
    fontSize: 14,
    fontWeight: '700',
    color: '#0F172A',
    marginBottom: 12,
  },
  wifiOptionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 12,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    marginBottom: 10,
    backgroundColor: '#F8FAFC',
  },
  wifiOptionRowSelected: {
    borderColor: '#EA580C',
    backgroundColor: '#FFFBF7',
  },
  wifiOptionTitle: {
    fontSize: 14,
    fontWeight: '700',
    color: '#0F172A',
  },
  wifiOptionSub: {
    fontSize: 11,
    color: '#64748B',
    marginTop: 2,
  },
  inputGroup: {
    marginBottom: 12,
  },
  inputLabel: {
    fontSize: 13,
    fontWeight: '600',
    color: '#334155',
    marginBottom: 6,
  },
  textInput: {
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
    color: '#0F172A',
  },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingTop: 8,
    borderTopWidth: 1,
    borderTopColor: '#F1F5F9',
  },
  switchTitle: {
    fontSize: 13,
    fontWeight: '700',
    color: '#0F172A',
  },
  switchSub: {
    fontSize: 11,
    color: '#64748B',
    marginTop: 2,
  },

  // ---- 9. Khối xin quyền hệ thống (Bluetooth, Vị trí, Camera) & hộp trạng thái ----
  // Permissions Card
  permissionCard: {
    backgroundColor: '#FFF',
    borderRadius: 14,
    padding: 16,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    marginBottom: 16,
  },
  permRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 14,
  },
  permIconBox: {
    width: 40,
    height: 40,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 12,
  },
  permTitle: {
    fontSize: 14,
    fontWeight: '700',
    color: '#0F172A',
  },
  permDesc: {
    fontSize: 11,
    color: '#64748B',
    marginTop: 2,
  },
  unauthorizedBox: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FEF2F2',
    padding: 12,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#FECACA',
    marginBottom: 16,
  },
  unauthorizedText: {
    fontSize: 12,
    color: '#991B1B',
    marginLeft: 8,
    flex: 1,
  },
  authorizedBox: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#ECFDF5',
    padding: 12,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#A7F3D0',
    marginBottom: 16,
  },
  authorizedText: {
    fontSize: 12,
    color: '#065F46',
    marginLeft: 8,
    flex: 1,
  },

  // ---- 10. Màn hình Radar quét thiết bị Bluetooth BLE & thẻ kết quả tìm thấy ----
  // Radar Screen
  radarContainer: {
    alignItems: 'center',
    justifyContent: 'center',
    height: 180,
    marginBottom: 16,
  },
  radarCircleOuter: {
    position: 'absolute',
    width: 160,
    height: 160,
    borderRadius: 80,
    backgroundColor: 'rgba(16, 185, 129, 0.15)',
    borderWidth: 1,
    borderColor: '#10B981',
  },
  radarCircleMid: {
    position: 'absolute',
    width: 100,
    height: 100,
    borderRadius: 50,
    backgroundColor: 'rgba(16, 185, 129, 0.25)',
  },
  radarCenter: {
    width: 50,
    height: 50,
    borderRadius: 25,
    backgroundColor: '#059669',
    alignItems: 'center',
    justifyContent: 'center',
    elevation: 4,
  },
  radarStatusText: {
    marginTop: 140,
    fontSize: 12,
    fontWeight: '600',
    color: '#059669',
  },
  testSimBox: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FFF',
    borderRadius: 12,
    padding: 12,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    marginBottom: 16,
  },
  testSimTitle: {
    fontSize: 13,
    fontWeight: '700',
    color: '#0F172A',
  },
  testSimDesc: {
    fontSize: 11,
    color: '#64748B',
    marginTop: 2,
  },
  sectionHeader: {
    fontSize: 14,
    fontWeight: '700',
    color: '#0F172A',
    marginBottom: 10,
  },
  bleDeviceCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FFF',
    borderRadius: 14,
    padding: 14,
    marginBottom: 10,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  bleIconBox: {
    width: 44,
    height: 44,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  bleDeviceName: {
    fontSize: 14,
    fontWeight: '700',
    color: '#0F172A',
  },
  bleDeviceSub: {
    fontSize: 11,
    color: '#64748B',
    marginTop: 2,
  },
  bleServicesText: {
    fontSize: 10,
    color: '#059669',
    marginTop: 3,
    fontWeight: '600',
  },
  bleRssiBox: {
    alignItems: 'center',
    marginLeft: 6,
  },
  bleRssiText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#059669',
  },

  // ---- 11. Dải chip chọn người cao tuổi đeo vòng tay ----
  // Wearer selector
  wearerSelectBox: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginBottom: 20,
    justifyContent: 'center',
  },
  wearerChip: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 20,
    backgroundColor: '#F1F5F9',
    borderWidth: 1,
    borderColor: '#CBD5E1',
    gap: 6,
  },
  wearerChipActive: {
    backgroundColor: '#059669',
    borderColor: '#059669',
  },
  wearerChipText: {
    fontSize: 13,
    fontWeight: '600',
    color: '#334155',
  },
  wearerChipTextActive: {
    color: '#FFF',
  },

  // ---- 12. Danh sách thẻ cảm biến IoT phụ trợ khác ----
  // Other Sensors
  otherSensorCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FFF',
    borderRadius: 12,
    padding: 12,
    marginBottom: 8,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  otherSensorCardActive: {
    borderColor: '#7C3AED',
    backgroundColor: '#FAF5FF',
  },
  sensorIconBox: {
    width: 38,
    height: 38,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sensorCardTitle: {
    fontSize: 13,
    fontWeight: '700',
    color: '#0F172A',
  },
  sensorCardSub: {
    fontSize: 11,
    color: '#64748B',
    marginTop: 2,
  },

  // ---- 13. Màn hình hoàn tất thiết lập thành công & bảng tóm tắt thiết bị ----
  // Setup Success
  successContainer: {
    alignItems: 'center',
    paddingVertical: 16,
  },
  successIconOuter: {
    width: 90,
    height: 90,
    borderRadius: 45,
    backgroundColor: '#DCFCE7',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 16,
  },
  successIconInner: {
    width: 66,
    height: 66,
    borderRadius: 33,
    backgroundColor: '#10B981',
    alignItems: 'center',
    justifyContent: 'center',
  },
  successTitle: {
    fontSize: 22,
    fontWeight: '800',
    color: '#0F172A',
    marginBottom: 6,
    textAlign: 'center',
  },
  successSubtitle: {
    fontSize: 13,
    color: '#64748B',
    textAlign: 'center',
    marginBottom: 20,
    paddingHorizontal: 16,
    lineHeight: 18,
  },
  successDetailCard: {
    width: '100%',
    backgroundColor: '#FFF',
    borderRadius: 16,
    padding: 18,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    marginBottom: 24,
    elevation: 2,
  },
  successHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  successBadgeIcon: {
    width: 48,
    height: 48,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  successDeviceName: {
    fontSize: 16,
    fontWeight: '700',
    color: '#0F172A',
  },
  successDeviceType: {
    fontSize: 12,
    color: '#64748B',
    marginTop: 2,
  },
  divider: {
    height: 1,
    backgroundColor: '#F1F5F9',
    marginVertical: 14,
  },
  successRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginBottom: 8,
  },
  successLabel: {
    fontSize: 12,
    color: '#64748B',
  },
  successValue: {
    fontSize: 12,
    fontWeight: '600',
    color: '#0F172A',
    maxWidth: '65%',
    textAlign: 'right',
  },

  // ---- 14. Hộp thoại Modal chung (xin quyền BLE / thông báo lỗi kết nối) ----
  // Modals
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.6)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  modalCard: {
    width: '100%',
    backgroundColor: '#FFF',
    borderRadius: 20,
    padding: 22,
    alignItems: 'center',
    elevation: 8,
  },
  modalIconBox: {
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: '#EFF6FF',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 14,
  },
  modalTitle: {
    fontSize: 18,
    fontWeight: '800',
    color: '#0F172A',
    marginBottom: 8,
    textAlign: 'center',
  },
  modalMessage: {
    fontSize: 13,
    color: '#475569',
    textAlign: 'center',
    lineHeight: 19,
    marginBottom: 20,
  },
  modalButtonRow: {
    flexDirection: 'row',
    width: '100%',
    gap: 12,
  },
  modalCancelBtn: {
    flex: 1,
    paddingVertical: 12,
    borderRadius: 12,
    backgroundColor: '#F1F5F9',
    alignItems: 'center',
  },
  modalCancelText: {
    fontSize: 14,
    fontWeight: '600',
    color: '#64748B',
  },
  modalConfirmBtn: {
    flex: 1,
    paddingVertical: 12,
    borderRadius: 12,
    backgroundColor: '#2563EB',
    alignItems: 'center',
  },
  modalConfirmText: {
    fontSize: 14,
    fontWeight: '700',
    color: '#FFF',
  },

  // =========================================================
  // 15. Xác nhận trạng thái đèn LED, nút Tiếp tục bị khóa & badge SoftAP
  // =========================================================
  // LED confirm & separate action styles
  ledConfirmCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FFF7ED',
    borderWidth: 1.5,
    borderColor: '#FED7AA',
    borderRadius: 14,
    padding: 14,
    marginTop: 16,
    marginBottom: 6,
  },
  ledConfirmCardActive: {
    borderColor: '#EA580C',
    backgroundColor: '#FFF7ED',
  },
  ledConfirmTitle: {
    fontSize: 14,
    fontWeight: '700',
    color: '#9A3412',
  },
  ledConfirmSub: {
    fontSize: 12,
    color: '#C2410C',
    marginTop: 2,
  },
  continueButtonSection: {
    width: '100%',
    alignSelf: 'stretch',
    marginTop: 12,
    marginBottom: 16,
  },
  primaryActionButtonDisabled: {
    backgroundColor: '#CBD5E1',
    opacity: 0.6,
  },

  // SoftAP graphic badge
  softApIndicatorRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 8,
  },
  ssidBadgeGraphic: {
    backgroundColor: '#E0F2FE',
    borderWidth: 1,
    borderColor: '#BAE6FD',
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  ssidBadgeGraphicText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#0284C7',
  },

  // =========================================================
  // 16. Bottom Sheet mô phỏng màn hình Cài đặt Wi-Fi của điện thoại
  // =========================================================
  // Phone Wi-Fi Settings Panel
  phoneSettingsOverlay: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.65)',
    justifyContent: 'flex-end',
  },
  phoneSettingsSafeArea: {
    maxHeight: '85%',
  },
  phoneSettingsCard: {
    backgroundColor: '#F8FAFC',
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    paddingHorizontal: 20,
    paddingTop: 16,
    paddingBottom: 28,
    minHeight: 480,
  },
  phoneSettingsHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingBottom: 14,
    borderBottomWidth: 1,
    borderBottomColor: '#E2E8F0',
  },
  phoneSettingsBackBtn: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  phoneSettingsBackText: {
    fontSize: 15,
    fontWeight: '600',
    color: '#0284C7',
    marginLeft: 2,
  },
  phoneSettingsTitle: {
    fontSize: 17,
    fontWeight: '800',
    color: '#0F172A',
  },
  phoneWifiToggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#FFF',
    padding: 14,
    borderRadius: 14,
    marginTop: 14,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  phoneWifiIconCircle: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: '#E0F2FE',
    alignItems: 'center',
    justifyContent: 'center',
  },
  phoneWifiToggleLabel: {
    fontSize: 15,
    fontWeight: '700',
    color: '#0F172A',
  },
  phoneWifiToggleSub: {
    fontSize: 11,
    color: '#64748B',
    marginTop: 1,
  },
  phoneWifiHelperBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#F0F9FF',
    padding: 12,
    borderRadius: 12,
    marginTop: 12,
    gap: 8,
    borderWidth: 1,
    borderColor: '#BAE6FD',
  },
  phoneWifiHelperText: {
    fontSize: 12,
    color: '#0369A1',
    flex: 1,
    lineHeight: 16,
  },
  networkSectionHeader: {
    fontSize: 11,
    fontWeight: '700',
    color: '#94A3B8',
    textTransform: 'uppercase',
    marginTop: 16,
    marginBottom: 8,
    letterSpacing: 0.5,
  },
  phoneNetworkListScroll: {
    maxHeight: 250,
  },
  phoneNetworkItem: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#FFF',
    padding: 14,
    borderRadius: 14,
    marginBottom: 8,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  phoneNetworkItemSelected: {
    borderColor: '#0284C7',
    backgroundColor: '#F0F9FF',
  },
  networkItemLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    flex: 1,
  },
  networkItemRight: {
    marginLeft: 8,
  },
  networkItemSsid: {
    fontSize: 14,
    fontWeight: '700',
    color: '#0F172A',
  },
  networkItemDesc: {
    fontSize: 11,
    color: '#64748B',
    marginTop: 2,
  },
  cameraTargetBadge: {
    backgroundColor: '#FFF7ED',
    borderWidth: 1,
    borderColor: '#FED7AA',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
  },
  cameraTargetBadgeText: {
    fontSize: 10,
    fontWeight: '700',
    color: '#EA580C',
  },
  connectingToast: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(15, 23, 42, 0.9)',
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 20,
    marginTop: 12,
    alignSelf: 'center',
    gap: 8,
  },
  connectingToastText: {
    color: '#FFF',
    fontSize: 12,
    fontWeight: '600',
  },

  // =========================================================
  // 17. Hộp hỏi đáp khi đèn không nhấp nháy & Modal hướng dẫn Reset cứng
  // =========================================================
  // LED Help Question & Reset Guide Modal Styles
  ledHelpQuestionCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#F0F9FF',
    borderWidth: 1,
    borderColor: '#BAE6FD',
    borderRadius: 14,
    padding: 12,
    marginBottom: 14,
  },
  ledHelpIconCircle: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: '#E0F2FE',
    alignItems: 'center',
    justifyContent: 'center',
  },
  ledHelpQuestionTitle: {
    fontSize: 13,
    fontWeight: '700',
    color: '#0369A1',
  },
  ledHelpQuestionSubtitle: {
    fontSize: 11,
    color: '#0284C7',
    marginTop: 1,
  },
  resetGuideModalCard: {
    width: '100%',
    maxWidth: 420,
    backgroundColor: '#FFF',
    borderRadius: 20,
    padding: 20,
    elevation: 10,
  },
  resetModalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 14,
  },
  resetModalIconBox: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: '#FFF7ED',
    alignItems: 'center',
    justifyContent: 'center',
  },
  resetModalTitle: {
    fontSize: 16,
    fontWeight: '800',
    color: '#0F172A',
  },
  resetModalSub: {
    fontSize: 11,
    color: '#64748B',
    marginTop: 1,
  },
  resetGraphicCard: {
    backgroundColor: '#FFF7ED',
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#FED7AA',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 18,
    marginBottom: 14,
    gap: 8,
  },
  resetButtonPointerBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#EA580C',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 12,
    gap: 6,
  },
  resetButtonPointerText: {
    color: '#FFF',
    fontSize: 11,
    fontWeight: '700',
  },
  resetStepsList: {
    gap: 10,
    marginBottom: 16,
  },
  resetStepItem: {
    flexDirection: 'row',
    alignItems: 'flex-start',
  },
  resetStepNum: {
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: '#F1F5F9',
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 10,
    marginTop: 1,
  },
  resetStepNumText: {
    fontSize: 11,
    fontWeight: '800',
    color: '#475569',
  },
  resetStepText: {
    flex: 1,
    fontSize: 12,
    color: '#334155',
    lineHeight: 17,
  },

  // =========================================================
  // 18. Luồng hướng dẫn kết nối Wi-Fi SoftAP chi tiết (4 màn hình nối tiếp)
  // =========================================================
  // SOFTAP ONBOARDING FLOW STYLES (Ảnh 2, 3, 4, 5)

  // Màn hình 1: WIFI_GUIDE (Minh họa tem mã vạch/MAC dưới đế Camera)
  softApGuideContainer: {
    paddingTop: 8,
    paddingBottom: 30,
  },
  softApGuideTitle: {
    fontSize: 20,
    fontWeight: '800',
    color: '#0F172A',
    marginBottom: 12,
  },
  softApGuideSubtitle: {
    fontSize: 14,
    color: '#334155',
    lineHeight: 21,
    marginBottom: 10,
  },
  guideDetailText: {
    fontSize: 13,
    color: '#64748B',
    lineHeight: 19,
    marginBottom: 24,
  },
  barcodeGraphicWrapper: {
    alignItems: 'center',
    justifyContent: 'center',
    marginVertical: 16,
    position: 'relative',
  },
  // Thẻ mã vạch phóng đại đặt nổi ở lớp trên cùng (`zIndex: 3`) giúp đọc rõ MAC/SSID
  enlargedBarcodeCard: {
    backgroundColor: '#FFF',
    borderWidth: 2,
    borderColor: '#0284C7',
    borderRadius: 10,
    paddingHorizontal: 16,
    paddingVertical: 10,
    alignItems: 'center',
    shadowColor: '#0284C7',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.15,
    shadowRadius: 8,
    elevation: 4,
    zIndex: 3,
  },
  barcodeBarsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 6,
  },
  barcodeMacText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#0F172A',
    letterSpacing: 0.5,
  },
  barcodeSsidBadge: {
    fontSize: 10,
    fontWeight: '800',
    color: '#0284C7',
    marginTop: 2,
  },
  // Hình nón ánh sáng phóng đại tạo chiều sâu 3D bằng `perspective` kết hợp xoay trục X (`rotateX`)
  projectionCone: {
    width: 140,
    height: 48,
    backgroundColor: 'rgba(56, 189, 248, 0.22)',
    borderLeftWidth: 1,
    borderRightWidth: 1,
    borderColor: 'rgba(2, 132, 199, 0.3)',
    transform: [{ perspective: 100 }, { rotateX: '55deg' }],
    zIndex: 2,
    marginVertical: -8,
  },
  // Hình minh họa mặt đáy tròn của Camera và 3 chân đế cao su chống trượt
  cameraBaseCircle: {
    width: 170,
    height: 170,
    borderRadius: 85,
    borderWidth: 3,
    borderColor: '#CBD5E1',
    backgroundColor: '#F8FAFC',
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
    zIndex: 1,
  },
  rubberFoot: {
    position: 'absolute',
    backgroundColor: '#94A3B8',
    borderRadius: 4,
  },
  rubberFootTop: {
    top: 8,
    width: 28,
    height: 6,
  },
  rubberFootLeft: {
    left: 8,
    width: 6,
    height: 28,
  },
  rubberFootRight: {
    right: 8,
    width: 6,
    height: 28,
  },
  cameraBaseInnerRing: {
    width: 110,
    height: 110,
    borderRadius: 55,
    borderWidth: 2,
    borderColor: '#E2E8F0',
    alignItems: 'center',
    justifyContent: 'center',
  },
  cameraBaseCenterHole: {
    width: 16,
    height: 16,
    borderRadius: 8,
    backgroundColor: '#CBD5E1',
  },
  miniBarcodeSticker: {
    position: 'absolute',
    bottom: 12,
    backgroundColor: '#FFF',
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 4,
    paddingHorizontal: 6,
    paddingVertical: 2,
    alignItems: 'center',
  },
  miniBarcodeBars: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 2,
  },
  miniBarcodeText: {
    fontSize: 7,
    color: '#64748B',
    fontWeight: '600',
  },
  bottomActionSection: {
    marginTop: 32,
    paddingHorizontal: 4,
  },
  primaryPillBtn: {
    backgroundColor: '#0284C7',
    height: 52,
    borderRadius: 26,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#0284C7',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.25,
    shadowRadius: 8,
    elevation: 4,
  },
  primaryPillBtnText: {
    color: '#FFF',
    fontSize: 16,
    fontWeight: '700',
  },

  // Màn hình 2: Hộp thoại cảnh báo chuyển mạng Wi-Fi điện thoại sang điểm phát Camera
  warningModalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.55)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 24,
  },
  warningDialogCard: {
    width: '100%',
    maxWidth: 360,
    backgroundColor: '#FFF',
    borderRadius: 20,
    padding: 24,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.2,
    shadowRadius: 16,
    elevation: 10,
  },
  warningDialogText: {
    fontSize: 16,
    fontWeight: '600',
    color: '#1E293B',
    lineHeight: 24,
    marginBottom: 20,
  },
  warningActionColumn: {
    alignItems: 'flex-end',
    gap: 14,
  },
  warningActionBtn: {
    paddingVertical: 6,
    paddingHorizontal: 12,
  },
  warningActionPrimaryText: {
    color: '#0284C7',
    fontSize: 15,
    fontWeight: '700',
  },
  warningActionCancelText: {
    color: '#64748B',
    fontSize: 15,
    fontWeight: '600',
  },

  // Màn hình 3: Bảng chọn mạng Wi-Fi khả dụng & thẻ mạng đang kết nối
  phoneSettingsScanBtn: {
    width: 40,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center',
  },
  phoneConnectedCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#0284C7',
    borderRadius: 16,
    padding: 16,
    marginBottom: 20,
    shadowColor: '#0284C7',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.2,
    shadowRadius: 8,
    elevation: 4,
  },
  phoneConnectedIconBox: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: 'rgba(255, 255, 255, 0.2)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  phoneConnectedSsid: {
    fontSize: 16,
    fontWeight: '800',
    color: '#FFF',
  },
  phoneBandTag: {
    backgroundColor: 'rgba(255, 255, 255, 0.25)',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
  },
  phoneBandTagText: {
    fontSize: 10,
    fontWeight: '700',
    color: '#FFF',
  },
  phoneConnectedSub: {
    fontSize: 12,
    color: 'rgba(255, 255, 255, 0.85)',
    marginTop: 2,
  },
  phoneConnectedArrowCircle: {
    width: 26,
    height: 26,
    borderRadius: 13,
    backgroundColor: '#FFF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  phoneAvailableSectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 12,
    paddingHorizontal: 4,
  },
  phoneAvailableSectionTitle: {
    fontSize: 15,
    fontWeight: '700',
    color: '#475569',
  },
  phoneNetworkItemTarget: {
    backgroundColor: '#F0F9FF',
    borderColor: '#BAE6FD',
  },
  phoneNetworkTagBox: {
    backgroundColor: '#F1F5F9',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
  },
  phoneNetworkTagText: {
    fontSize: 10,
    fontWeight: '700',
    color: '#64748B',
  },

  // Màn hình 4: WIFI_SEARCHING (Màn hình radar nền xanh dò tìm ghép nối Camera & Điện thoại)
  searchingContainer: {
    flex: 1,
    backgroundColor: '#0284C7',
    justifyContent: 'space-between',
    paddingHorizontal: 24,
    paddingVertical: 20,
  },
  searchingHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-start',
    marginTop: 8,
  },
  searchingCloseBtn: {
    width: 44,
    height: 44,
    justifyContent: 'center',
    alignItems: 'center',
  },
  searchingTitle: {
    fontSize: 18,
    fontWeight: '700',
    color: '#FFF',
    textAlign: 'center',
    marginTop: 12,
    paddingHorizontal: 16,
  },
  searchingCenter: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
  },
  // Vòng sóng radar lan tỏa và 3 vệt tia tín hiệu xoay chéo quanh biểu tượng Camera-Điện thoại
  radarPulseCircle: {
    position: 'absolute',
    width: 220,
    height: 220,
    borderRadius: 110,
    borderWidth: 2,
    borderColor: 'rgba(255, 255, 255, 0.6)',
    backgroundColor: 'rgba(255, 255, 255, 0.08)',
  },
  searchingCameraCircleOuter: {
    width: 120,
    height: 120,
    borderRadius: 60,
    backgroundColor: 'rgba(255, 255, 255, 0.18)',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 12,
  },
  searchingCameraCircleInner: {
    width: 80,
    height: 80,
    borderRadius: 40,
    backgroundColor: '#FFF',
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.15,
    shadowRadius: 8,
    elevation: 5,
  },
  searchingPlusBadge: {
    width: 24,
    height: 24,
    borderRadius: 12,
    backgroundColor: 'rgba(255, 255, 255, 0.25)',
    alignItems: 'center',
    justifyContent: 'center',
    marginVertical: 6,
  },
  searchingPlusText: {
    color: '#FFF',
    fontSize: 16,
    fontWeight: '800',
    lineHeight: 18,
  },
  searchingStreakLine1: {
    position: 'absolute',
    top: '25%',
    left: '15%',
    width: 36,
    height: 4,
    borderRadius: 2,
    backgroundColor: 'rgba(255,255,255,0.4)',
    transform: [{ rotate: '-40deg' }],
  },
  searchingStreakLine2: {
    position: 'absolute',
    top: '35%',
    right: '12%',
    width: 44,
    height: 4,
    borderRadius: 2,
    backgroundColor: 'rgba(255,255,255,0.35)',
    transform: [{ rotate: '35deg' }],
  },
  searchingStreakLine3: {
    position: 'absolute',
    bottom: '30%',
    right: '16%',
    width: 30,
    height: 4,
    borderRadius: 2,
    backgroundColor: 'rgba(255,255,255,0.3)',
    transform: [{ rotate: '-45deg' }],
  },
  searchingPhoneCircleOuter: {
    width: 150,
    height: 150,
    borderRadius: 75,
    backgroundColor: 'rgba(255, 255, 255, 0.18)',
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 12,
  },
  searchingPhoneBody: {
    width: 76,
    height: 124,
    borderRadius: 14,
    backgroundColor: '#1E293B',
    borderWidth: 2,
    borderColor: '#334155',
    padding: 6,
    alignItems: 'center',
    justifyContent: 'space-between',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.2,
    shadowRadius: 10,
    elevation: 6,
  },
  searchingPhoneSpeaker: {
    width: 18,
    height: 3,
    borderRadius: 1.5,
    backgroundColor: '#64748B',
    marginTop: 2,
  },
  searchingPhoneScreen: {
    width: 60,
    height: 86,
    borderRadius: 6,
    backgroundColor: '#0284C7',
    alignItems: 'center',
    justifyContent: 'center',
  },
  searchingPhoneHomeButton: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: '#475569',
    marginBottom: 2,
  },
  searchingFooter: {
    paddingHorizontal: 20,
    paddingBottom: 24,
  },
  searchingFooterText: {
    fontSize: 14,
    color: 'rgba(255, 255, 255, 0.95)',
    textAlign: 'center',
    lineHeight: 20,
  },
});
