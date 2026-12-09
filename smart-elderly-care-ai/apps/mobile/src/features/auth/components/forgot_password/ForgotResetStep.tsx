/**
 * TỔNG QUAN FILE: ForgotResetStep.tsx (apps/mobile/src/features/auth/components/forgot_password)
 * - Vai trò: Bước 3 của luồng Quên mật khẩu: nhập và xác nhận mật khẩu mới kèm hướng dẫn tiêu chuẩn độ dài/ký tự và nút bật/tắt hiện mật khẩu.
 * - Ai gọi / Nơi sử dụng: Màn hình Quên mật khẩu (`ForgotPasswordScreen`) trong feature `auth` của `mobile`.
 * - Luồng dữ liệu: Controlled component nhận giá trị 2 ô mật khẩu, trạng thái `showPassword`/`showConfirmPassword` và các callback tương ứng từ cha.
 */

import React from 'react';
import { View, Text, TextInput, TouchableOpacity, StyleSheet } from 'react-native';
import { Ionicons } from '@expo/vector-icons';

/** Props quản lý hai ô nhập mật khẩu mới và trạng thái ẩn/hiện mật khẩu. */
interface ForgotResetStepProps {
  /** Giá trị mật khẩu mới. */
  password: string;
  /** Callback cập nhật mật khẩu mới. */
  onChangePassword: (text: string) => void;
  /** Giá trị ô xác nhận lại mật khẩu mới. */
  confirmPassword: string;
  /** Callback cập nhật ô xác nhận mật khẩu. */
  onChangeConfirmPassword: (text: string) => void;
  /** Cờ bật/tắt hiển thị ký tự ở ô mật khẩu mới. */
  showPassword: boolean;
  /** Callback đảo trạng thái ẩn/hiện mật khẩu mới. */
  onToggleShowPassword: () => void;
  /** Cờ bật/tắt hiển thị ký tự ở ô xác nhận mật khẩu. */
  showConfirmPassword: boolean;
  /** Callback đảo trạng thái ẩn/hiện ô xác nhận mật khẩu. */
  onToggleShowConfirmPassword: () => void;
}

/** Hiển thị form thiết lập mật khẩu mới kèm hộp tiêu chuẩn bảo mật. */
export const ForgotResetStep: React.FC<ForgotResetStepProps> = ({
  password,
  onChangePassword,
  confirmPassword,
  onChangeConfirmPassword,
  showPassword,
  onToggleShowPassword,
  showConfirmPassword,
  onToggleShowConfirmPassword,
}) => {
  return (
    <View style={styles.passwordGroup}>
      {/* Ô nhập mật khẩu mới */}
      <View style={styles.inputContainer}>
        <TextInput
          style={styles.input}
          placeholder="Mật khẩu mới (8-16 ký tự)"
          placeholderTextColor="#B8B8B8"
          value={password}
          onChangeText={onChangePassword}
          secureTextEntry={!showPassword}
        />
        <TouchableOpacity onPress={onToggleShowPassword}>
          <Ionicons name={showPassword ? 'eye-outline' : 'eye-off-outline'} size={25} color="#333333" />
        </TouchableOpacity>
      </View>

      {/* Khung hướng dẫn tiêu chuẩn an toàn mật khẩu */}
      <View style={styles.requirements}>
        <Text style={styles.requirementTitle}>Yêu cầu bảo mật mật khẩu:</Text>
        <Text style={styles.requirement}>◯  Độ dài từ 8 đến 16 ký tự</Text>
        <Text style={styles.requirement}>◯  Nên bao gồm chữ cái, chữ số và ký tự đặc biệt</Text>
      </View>

      {/* Ô xác nhận lại mật khẩu mới */}
      <View style={styles.inputContainer}>
        <TextInput
          style={styles.input}
          placeholder="Xác nhận lại mật khẩu mới"
          placeholderTextColor="#B8B8B8"
          value={confirmPassword}
          onChangeText={onChangeConfirmPassword}
          secureTextEntry={!showConfirmPassword}
        />
        <TouchableOpacity onPress={onToggleShowConfirmPassword}>
          <Ionicons
            name={showConfirmPassword ? 'eye-outline' : 'eye-off-outline'}
            size={25}
            color="#333333"
          />
        </TouchableOpacity>
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  passwordGroup: {
    gap: 14,
  },
  inputContainer: {
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: '#E5E5E5',
    borderRadius: 14,
    paddingHorizontal: 18,
  },
  input: {
    flex: 1,
    color: '#2F2F2F',
    fontSize: 17,
    padding: 0,
    borderWidth: 0,
    outlineWidth: 0,
  },
  requirements: {
    backgroundColor: '#F8FAFC',
    borderRadius: 14,
    padding: 16,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  requirementTitle: {
    color: '#475569',
    fontSize: 15,
    fontWeight: '600',
    marginBottom: 8,
  },
  requirement: {
    color: '#64748B',
    fontSize: 14,
    lineHeight: 20,
  },
});

