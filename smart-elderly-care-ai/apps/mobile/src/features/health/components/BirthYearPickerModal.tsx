/**
 * ============================================================================
 * TỔNG QUAN FILE: BirthYearPickerModal.tsx (apps/mobile/src/features/health/components)
 * ============================================================================
 * - Vai trò: Modal danh sách cuộn cho phép chọn nhanh năm sinh người cao tuổi (từ 1920 đến 1970).
 * - Ai gọi / Nơi sử dụng: Màn hình hồ sơ y tế bệnh nhân (`PatientMedicalRecordScreen`) hoặc form nhập thông tin cụ.
 * - Luồng dữ liệu: Khi mở modal (`visible = true`), `useEffect` tính vị trí hàng của `selectedYear`
 *   (hoặc mặc định 1950), tự động cuộn `ScrollView` tới đúng vị trí đó; chọn dòng sẽ gọi `onSelectYear` và đóng modal.
 */
// Modal cho phép chọn năm sinh từ 1920 đến 1970 kèm tuổi và tự động cuộn tới năm đang chọn.
import React, { useEffect, useRef } from 'react';
import { Modal, ScrollView, StyleSheet, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { LocalizedText as Text } from '../../../i18n/LocalizedComponents';

/**
 * Props đầu vào cho modal chọn năm sinh người cao tuổi (hỗ trợ Dark/Light mode).
 */
interface BirthYearPickerModalProps {
  visible: boolean;
  selectedYear: string;
  onSelectYear: (year: string) => void;
  onClose: () => void;
  isDarkMode?: boolean;
  bgCard?: string;
  borderCol?: string;
  textTitle?: string;
}

// Danh sách cố định các năm sinh từ 1920..1970 và chiều cao cố định mỗi dòng để tính offset cuộn.
const YEARS = Array.from({ length: 1970 - 1920 + 1 }, (_, i) => 1920 + i);
const ROW_HEIGHT = 44;

/** Modal hiển thị danh sách năm sinh kèm số tuổi tương ứng để người dùng chọn nhanh. */
export const BirthYearPickerModal: React.FC<BirthYearPickerModalProps> = ({
  visible,
  selectedYear,
  onSelectYear,
  onClose,
  isDarkMode = false,
  bgCard = '#FFFFFF',
  borderCol = '#E2E8F0',
  textTitle = '#0F172A',
}) => {
  const scrollRef = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const currentYear = new Date().getFullYear();

  // Tự động cuộn danh sách tới năm đang chọn (hoặc mặc định 1950) khi mở modal; trừ 2 dòng để căn giữa mắt nhìn.
  useEffect(() => {
    if (!visible) return;
    const targetYear = parseInt(selectedYear, 10);
    const anchor = !isNaN(targetYear) && targetYear >= 1920 && targetYear <= 1970 ? targetYear : 1950;
    const index = anchor - 1920;
    const timer = setTimeout(() => {
      scrollRef.current?.scrollTo({ y: Math.max(0, index * ROW_HEIGHT - ROW_HEIGHT * 2), animated: false });
    }, 50);
    return () => clearTimeout(timer);
  }, [visible, selectedYear]);

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      {/* Chạm ra vùng nền mờ bên ngoài để đóng modal; chặn sự kiện nổi bọt bên trong card */}
      <TouchableOpacity style={styles.overlay} activeOpacity={1} onPress={onClose}>
        <View
          style={[styles.card, { backgroundColor: bgCard, borderColor: borderCol }]}
          onStartShouldSetResponder={() => true}
        >
          {/* Thanh tiêu đề modal */}
          <View style={[styles.header, { borderBottomColor: borderCol }]}>
            <Text style={[styles.title, { color: textTitle }]}>Chọn năm sinh (1920 – 1970)</Text>
            <TouchableOpacity onPress={onClose} hitSlop={8}>
              <Ionicons name="close" size={20} color="#94A3B8" />
            </TouchableOpacity>
          </View>

          {/* Danh sách từng năm sinh kèm tuổi quy đổi theo năm hiện tại */}
          <ScrollView ref={scrollRef} style={styles.list} showsVerticalScrollIndicator>
            {YEARS.map((yr) => {
              const yrStr = String(yr);
              const isSelected = selectedYear === yrStr;
              const age = currentYear - yr;
              return (
                <TouchableOpacity
                  key={yr}
                  activeOpacity={0.75}
                  onPress={() => {
                    onSelectYear(yrStr);
                    onClose();
                  }}
                  style={[
                    styles.row,
                    isSelected && {
                      backgroundColor: isDarkMode ? 'rgba(249, 115, 22, 0.2)' : '#FFF7ED',
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.yearText,
                      { color: isSelected ? '#EA580C' : textTitle, fontWeight: isSelected ? '800' : '600' },
                    ]}
                  >
                    {yr}
                  </Text>
                  <Text style={[styles.ageText, { color: isSelected ? '#EA580C' : '#64748B' }]}>
                    {age} tuổi
                  </Text>
                </TouchableOpacity>
              );
            })}
          </ScrollView>
        </View>
      </TouchableOpacity>
    </Modal>
  );
};

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.6)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 24,
  },
  card: {
    width: '100%',
    maxWidth: 320,
    borderRadius: 20,
    borderWidth: 1,
    overflow: 'hidden',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  title: {
    fontSize: 15,
    fontWeight: '800',
  },
  list: {
    maxHeight: 280,
  },
  row: {
    height: ROW_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
  },
  yearText: {
    fontSize: 15,
  },
  ageText: {
    fontSize: 13,
    fontWeight: '600',
  },
});

export default BirthYearPickerModal;
