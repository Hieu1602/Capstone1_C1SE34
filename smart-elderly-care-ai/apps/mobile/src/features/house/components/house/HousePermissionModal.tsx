/**
 * TỔNG QUAN FILE: HousePermissionModal.tsx
 * - Vai trò: Component Modal hiển thị thông tin Chủ hộ (Owner) hoặc hộp thoại xác nhận xóa một thành viên khỏi căn nhà.
 * - Ai gọi / Nơi sử dụng: Được render bởi màn hình HouseDetailScreen.tsx khi Chủ hộ bấm vào một thành viên trong danh sách để xem thông tin hoặc xóa thành viên.
 * - Luồng dữ liệu / Cách hoạt động:
 *   + Nhận dữ liệu thành viên (`member`), các cờ trạng thái (`visible`, `isConfirmingDelete`, `isDeletingMember`) và callback xử lý từ component cha qua props.
 *   + Dựa vào `isOwner` để rẽ nhánh giao diện:
 *     1. Nếu là Chủ sở hữu (`OWNER`): hiển thị thông báo quyền quản trị tối cao, không cho phép xóa.
 *     2. Nếu là thành viên thường/bác sĩ: hiển thị giao diện xác nhận xóa thành viên kèm tên, số điện thoại đã che một phần (`maskPhoneNumber`) và nút Hủy bỏ / Xóa thành viên.
 *   + Lưu ý: Interface props hiện có giữ sẵn các prop phân quyền RBAC chi tiết (`editRoleInHouse`, `editCanViewHealth`, ...) để đồng bộ chữ ký với màn hình cha `HouseDetailScreen`.
 */
import { maskPhoneNumber } from '../../../auth/utils/phoneValidation';
import React from 'react';
import {
  View,
  Text,
  StyleSheet,
  Modal,
  TouchableOpacity,
  ScrollView,
  Switch,
  ActivityIndicator,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';

/**
 * Props đầu vào của modal `HousePermissionModal`.
 * Tập hợp đầy đủ trạng thái hiển thị, dữ liệu thành viên, các trường phân quyền chi tiết,
 * hàm callback thao tác với API và bảng màu theo chế độ sáng/tối.
 */
interface HousePermissionModalProps {
  /** Bật/tắt hiển thị Modal */
  visible: boolean;
  /** Đối tượng thông tin thành viên đang được chọn */
  member: any;
  /** Cờ xác định modal đang ở trạng thái xác nhận xóa thành viên */
  isConfirmingDelete: boolean;
  /** Hàm cập nhật cờ xác nhận xóa */
  setIsConfirmingDelete: (val: boolean) => void;
  /** Trạng thái đang gọi API xóa thành viên (dùng để khóa nút và hiện spinner) */
  isDeletingMember: boolean;
  /** Trạng thái đang gọi API lưu phân quyền */
  isSavingPermissions: boolean;
  /** Vai trò trong nhà đang chỉnh sửa (ví dụ: MEMBER, ADMIN, DOCTOR) */
  editRoleInHouse: string;
  /** Hàm cập nhật vai trò đang chỉnh sửa */
  setEditRoleInHouse: (role: string) => void;
  /** Quyền xem chỉ số sức khỏe */
  editCanViewHealth: boolean;
  setEditCanViewHealth: (val: boolean) => void;
  /** Quyền xem luồng camera trực tiếp */
  editCanViewCamera: boolean;
  setEditCanViewCamera: (val: boolean) => void;
  /** Quyền xử lý cảnh báo khẩn cấp */
  editCanHandleEmergency: boolean;
  setEditCanHandleEmergency: (val: boolean) => void;
  /** Quyền quản lý thiết bị trong nhà */
  editCanManageDevices: boolean;
  setEditCanManageDevices: (val: boolean) => void;
  /** Quyền quản lý hồ sơ y tế/sức khỏe */
  editCanManageRecords: boolean;
  setEditCanManageRecords: (val: boolean) => void;
  /** Callback thực thi gọi API xóa thành viên khỏi nhà */
  onExecuteDelete: (member: any) => void;
  /** Callback chuyển sang bước xác nhận xóa thành viên */
  onRemoveMember: (member: any) => void;
  /** Callback lưu cấu hình phân quyền */
  onSavePermissions: () => void;
  /** Callback đóng modal */
  onClose: () => void;
  /** Cờ chế độ giao diện tối (Dark Mode) */
  isDarkMode: boolean;
  /** Bộ màu theme truyền từ màn hình cha */
  colors: {
    bgCard: string;
    borderCol: string;
    textTitle: string;
    textSub: string;
  };
}

/**
 * Component Modal xem thông tin Chủ hộ hoặc xác nhận xóa thành viên khỏi căn nhà.
 * Nhận các props điều khiển từ màn hình quản lý nhà và render dạng Bottom Sheet trượt từ dưới lên.
 */
export const HousePermissionModal: React.FC<HousePermissionModalProps> = ({
  visible,
  member,
  isConfirmingDelete,
  setIsConfirmingDelete,
  isDeletingMember,
  isSavingPermissions,
  editRoleInHouse,
  setEditRoleInHouse,
  editCanViewHealth,
  setEditCanViewHealth,
  editCanViewCamera,
  setEditCanViewCamera,
  editCanHandleEmergency,
  setEditCanHandleEmergency,
  editCanManageDevices,
  setEditCanManageDevices,
  editCanManageRecords,
  setEditCanManageRecords,
  onExecuteDelete,
  onRemoveMember,
  onSavePermissions,
  onClose,
  isDarkMode,
  colors: { bgCard, borderCol, textTitle, textSub },
}) => {
  // Kiểm tra tài khoản được chọn có phải Chủ hộ (Owner) để ẩn thao tác xóa
  const isOwner = Boolean(member?.is_owner || member?.role_in_house === 'OWNER');

  return (
    <Modal visible={visible} transparent animationType="slide">
      {/* Lớp phủ mờ toàn màn hình, căn nội dung modal xuống cạnh dưới (bottom sheet) */}
      <View style={styles.modalOverlay}>
        <View style={[styles.modalCard, { backgroundColor: bgCard, borderColor: borderCol }]}>
          {/* Phần đầu Modal: hiển thị tiêu đề theo vai trò, tên + SĐT đã che và nút đóng */}
          <View style={styles.modalHeaderRow}>
            <View>
              <Text style={[styles.modalTitle, { color: textTitle }]}>
                {isOwner ? 'Thông tin chủ hộ' : 'Xác nhận xóa thành viên'}
              </Text>
              <Text style={[styles.modalSub, { color: textSub }]}>
                {member?.full_name} ({maskPhoneNumber(member?.phone_number, '--')})
              </Text>
            </View>
            {/* Nút X đóng modal: reset trạng thái xác nhận xóa và vô hiệu hóa khi đang chạy API xóa */}
            <TouchableOpacity
              onPress={() => {
                setIsConfirmingDelete(false);
                onClose();
              }}
              style={styles.modalCloseBtn}
              disabled={isDeletingMember}
            >
              <Ionicons name="close" size={22} color={textSub} />
            </TouchableOpacity>
          </View>

          {/* Rẽ nhánh nội dung chính dựa trên vai trò: Chủ sở hữu chỉ xem thông báo, thành viên khác hiện xác nhận xóa */}
          {isOwner ? (
            /* Trường hợp là Chủ sở hữu: chỉ hiển thị thẻ giải thích toàn quyền quản trị */
            <View style={styles.ownerNoticeBox}>
              <Ionicons name="ribbon" size={28} color="#F59E0B" />
              <Text style={styles.ownerNoticeTitle}>Chủ sở hữu hệ thống (Owner)</Text>
              <Text style={styles.ownerNoticeText}>
                Tài khoản này là Chủ nhà, sở hữu toàn quyền quản trị căn nhà và thành viên. Không thể xóa Chủ hộ.
              </Text>
            </View>
          ) : (
            /* Giao diện xác nhận xóa thành viên khỏi căn nhà */
            <View style={styles.confirmDeleteContent}>
              {/* Vòng tròn biểu tượng thùng rác cảnh báo thao tác không thể hoàn tác */}
              <View style={styles.confirmDeleteIconCircle}>
                <Ionicons name="trash-outline" size={36} color="#EF4444" />
              </View>
              <Text style={[styles.confirmDeleteHeading, { color: textTitle }]}>
                Bạn có chắc muốn xóa thành viên này?
              </Text>
              <Text style={[styles.confirmDeleteDescription, { color: textSub }]}>
                Tài khoản <Text style={{ fontWeight: '700', color: textTitle }}>{member?.full_name}</Text> ({maskPhoneNumber(member?.phone_number, '--')}) sẽ bị xóa khỏi căn nhà và mất quyền truy cập dữ liệu căn nhà này.
              </Text>

              {/* Danh sách nút hủy hoặc xác nhận xóa thành viên khỏi căn nhà */}
              <View style={styles.confirmActionButtons}>
                {/* Nút Hủy bỏ: đóng modal mà không thực hiện xóa */}
                <TouchableOpacity
                  style={[
                    styles.cancelBtn,
                    { backgroundColor: isDarkMode ? '#1E293B' : '#F1F5F9', borderColor: borderCol },
                  ]}
                  onPress={onClose}
                  disabled={isDeletingMember}
                  activeOpacity={0.7}
                >
                  <Text style={[styles.cancelBtnText, { color: textSub }]}>Hủy bỏ</Text>
                </TouchableOpacity>

                {/* Nút Xác nhận xóa: hiện spinner khi đang gọi API, khóa bấm trùng lặp */}
                <TouchableOpacity
                  style={[styles.confirmExecuteDeleteBtn, isDeletingMember && { opacity: 0.7 }]}
                  onPress={() => onExecuteDelete(member)}
                  disabled={isDeletingMember}
                  activeOpacity={0.8}
                >
                  {isDeletingMember ? (
                    <ActivityIndicator color="#FFF" size="small" />
                  ) : (
                    <>
                      <Ionicons name="trash" size={16} color="#FFF" style={{ marginRight: 6 }} />
                      <Text style={styles.confirmExecuteDeleteBtnText}>Xóa thành viên</Text>
                    </>
                  )}
                </TouchableOpacity>
              </View>
            </View>
          )}
        </View>
      </View>
    </Modal>
  );
};

// StyleSheet định nghĩa bố cục bottom-sheet, thẻ thông báo chủ hộ và hộp xác nhận xóa thành viên.
const styles = StyleSheet.create({
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.5)',
    justifyContent: 'flex-end',
  },
  modalCard: {
    width: '100%',
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    padding: 20,
    borderWidth: 1,
    borderBottomWidth: 0,
  },
  modalHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 16,
  },
  modalCloseBtn: {
    padding: 4,
  },
  modalTitle: {
    fontSize: 18,
    fontWeight: '800',
  },
  modalSub: {
    fontSize: 13,
    marginTop: 2,
  },
  permSectionTitle: {
    fontSize: 13,
    fontWeight: '700',
    marginBottom: 10,
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  rolePickerRow: {
    flexDirection: 'row',
    gap: 10,
    marginBottom: 6,
  },
  roleOptionBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 10,
    borderRadius: 10,
    borderWidth: 1,
  },
  roleOptionActive: {
    borderColor: '#F97316',
    backgroundColor: '#FFF7ED',
  },
  roleOptionText: {
    fontSize: 13,
    fontWeight: '600',
  },
  roleOptionTextActive: {
    color: '#EA580C',
    fontWeight: '700',
  },
  permSwitchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 12,
    borderBottomWidth: 1,
  },
  permSwitchTitle: {
    fontSize: 14,
    fontWeight: '700',
  },
  permSwitchDesc: {
    fontSize: 12,
    lineHeight: 16,
    marginTop: 2,
  },
  modalActionButtons: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 18,
    paddingTop: 10,
  },
  removeBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 13,
    borderRadius: 12,
    borderWidth: 1,
    backgroundColor: '#FEF2F2',
  },
  removeBtnText: {
    fontSize: 14,
    fontWeight: '700',
    color: '#EF4444',
  },
  saveBtn: {
    flex: 2,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 13,
    borderRadius: 12,
    backgroundColor: '#F97316',
  },
  saveBtnText: {
    fontSize: 14,
    fontWeight: '800',
    color: '#FFFFFF',
  },
  ownerNoticeBox: {
    alignItems: 'center',
    padding: 24,
    borderRadius: 16,
    backgroundColor: '#FFFBEB',
    borderWidth: 1,
    borderColor: '#FDE68A',
    marginVertical: 10,
  },
  ownerNoticeTitle: {
    fontSize: 16,
    fontWeight: '800',
    color: '#B45309',
    marginTop: 10,
    marginBottom: 6,
  },
  ownerNoticeText: {
    fontSize: 13,
    color: '#92400E',
    textAlign: 'center',
    lineHeight: 18,
  },
  confirmDeleteContent: {
    alignItems: 'center',
    paddingVertical: 16,
  },
  confirmDeleteIconCircle: {
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: '#FEE2E2',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 14,
  },
  confirmDeleteHeading: {
    fontSize: 16,
    fontWeight: '800',
    textAlign: 'center',
    marginBottom: 8,
  },
  confirmDeleteDescription: {
    fontSize: 13,
    textAlign: 'center',
    lineHeight: 19,
    paddingHorizontal: 8,
    marginBottom: 20,
  },
  confirmActionButtons: {
    flexDirection: 'row',
    gap: 12,
    width: '100%',
  },
  cancelBtn: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 12,
    borderRadius: 12,
    borderWidth: 1,
  },
  cancelBtnText: {
    fontSize: 14,
    fontWeight: '700',
  },
  confirmExecuteDeleteBtn: {
    flex: 1.4,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 12,
    borderRadius: 12,
    backgroundColor: '#EF4444',
  },
  confirmExecuteDeleteBtnText: {
    fontSize: 14,
    fontWeight: '800',
    color: '#FFFFFF',
  },
});

