/**
 * TỔNG QUAN FILE: ForgotRequestStep.tsx (apps/mobile/src/features/auth/components/forgot_password)
 * - Vai trò: Bước 1 của luồng Quên mật khẩu: nhập số điện thoại tài khoản cần khôi phục để hệ thống gửi mã OTP.
 * - Ai gọi / Nơi sử dụng: Màn hình Quên mật khẩu (`ForgotPasswordScreen`) trong feature `auth` của `mobile`.
 * - Luồng dữ liệu: Controlled component nhận `phone` và callback `onChangePhone` từ màn hình cha.
 */

import React from 'react';
import { View, TextInput, StyleSheet } from 'react-native';
import { Ionicons } from '@expo/vector-icons';

/** Props đầu vào cho bước nhập số điện thoại khôi phục tài khoản. */
interface ForgotRequestStepProps {
  /** Số điện thoại người dùng đang nhập. */
  phone: string;
  /** Callback cập nhật giá trị số điện thoại. */
  onChangePhone: (text: string) => void;
}

/** Hiển thị ô nhập số điện thoại có biểu tượng điện thoại ở đầu. */
export const ForgotRequestStep: React.FC<ForgotRequestStepProps> = ({
  phone,
  onChangePhone,
}) => {
  return (
    /* Khung nhập số điện thoại tài khoản */
    <View style={styles.inputContainer}>
      <Ionicons name="call-outline" size={24} color="#333333" style={styles.inputIcon} />
      <TextInput
        style={styles.input}
        placeholder="Nhập số điện thoại của bạn"
        placeholderTextColor="#B8B8B8"
        value={phone}
        onChangeText={onChangePhone}
        keyboardType="phone-pad"
        autoFocus
      />
    </View>
  );
};

const styles = StyleSheet.create({
  inputContainer: {
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: '#E5E5E5',
    borderRadius: 14,
    paddingHorizontal: 18,
  },
  inputIcon: { marginRight: 14 },
  input: {
    flex: 1,
    color: '#2F2F2F',
    fontSize: 17,
    padding: 0,
    borderWidth: 0,
    outlineWidth: 0,
  },
});

