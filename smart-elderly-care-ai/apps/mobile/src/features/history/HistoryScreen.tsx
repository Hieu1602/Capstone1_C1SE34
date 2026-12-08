/**
 * ============================================================================
 * TỔNG QUAN FILE: HistoryScreen.tsx (apps/mobile/src/features/history)
 * ============================================================================
 * - Vai trò: Màn hình placeholder hiển thị Lịch sử theo 2 tab (`Sức khỏe` và `Sự kiện`).
 * - Ai gọi / Nơi sử dụng: Khai báo trong navigator lịch sử của ứng dụng Mobile (sẵn sàng mở rộng nối API sau).
 * - Cách hoạt động: Quản lý state `activeTab` (`'vitals' | 'incidents'`), render 2 nút chuyển tab
 *   và khung mô tả nội dung tương ứng trong `ScrollView`.
 */
// HistoryScreen.tsx – Xem lại nhật ký y tế & lịch sử sự kiện
import React, { useState } from 'react';
import { View, StyleSheet, TouchableOpacity, ScrollView } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { LocalizedText } from '../../i18n/LocalizedComponents';

/** Hai nhóm tab lịch sử hỗ trợ hiển thị trên màn hình. */
type Tab = 'vitals' | 'incidents';

/** Màn hình lịch sử tổng quan cho phép chuyển đổi giữa tab chỉ số sức khỏe và tab sự kiện. */
export default function HistoryScreen() {
  // Lưu tab đang được người dùng chọn ('vitals' mặc định khi mở màn hình)
  const [activeTab, setActiveTab] = useState<Tab>('vitals');

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: '#0F172A' }}>
      {/* Thanh tiêu đề màn hình Lịch sử */}
      <View style={styles.header}>
        <LocalizedText style={styles.title}>Lịch sử</LocalizedText>
      </View>

      {/* Thanh chuyển đổi giữa 2 tab Sức khỏe và Sự kiện */}
      <View style={styles.tabs}>
        {(['vitals', 'incidents'] as Tab[]).map((tab) => (
          <TouchableOpacity
            key={tab}
            style={[styles.tab, activeTab === tab && styles.tabActive]}
            onPress={() => setActiveTab(tab)}
          >
            <LocalizedText style={[styles.tabText, activeTab === tab && styles.tabTextActive]}>
              {tab === 'vitals' ? 'Sức khoẻ' : 'Sự kiện'}
            </LocalizedText>
          </TouchableOpacity>
        ))}
      </View>

      {/* Vùng nội dung chờ nối dữ liệu lịch sử thực tế từ API */}
      <ScrollView contentContainerStyle={{ padding: 16 }}>
        <LocalizedText style={styles.placeholder}>
          {activeTab === 'vitals'
            ? 'Biểu đồ lịch sử sức khoẻ theo ngày/tuần/tháng'
            : 'Danh sách sự kiện đã qua theo thời gian'}
        </LocalizedText>
        <LocalizedText style={styles.placeholderSub}>
          (Sẽ được triển khai với dữ liệu thực từ API)
        </LocalizedText>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  header: { padding: 20, borderBottomWidth: 1, borderBottomColor: '#1E293B' },
  title:  { color: '#F8FAFC', fontSize: 20, fontWeight: '700' },
  tabs:   { flexDirection: 'row', padding: 16, gap: 8 },
  tab:    { flex: 1, padding: 10, borderRadius: 10, backgroundColor: '#1E293B', alignItems: 'center' },
  tabActive: { backgroundColor: '#3B82F6' },
  tabText:   { color: '#64748B', fontWeight: '600' },
  tabTextActive: { color: '#FFF' },
  placeholder:    { color: '#94A3B8', fontSize: 16, textAlign: 'center', marginTop: 60 },
  placeholderSub: { color: '#475569', fontSize: 13, textAlign: 'center', marginTop: 8 },
});
