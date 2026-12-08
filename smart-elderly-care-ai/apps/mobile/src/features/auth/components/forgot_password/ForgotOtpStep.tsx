/**
 * TỔNG QUAN FILE: ForgotOtpStep.tsx (apps/mobile/src/features/auth/components/forgot_password)
 * - Vai trò: Bước 2 của luồng Quên mật khẩu: giao diện 6 ô nhập mã xác minh OTP (dùng `TextInput` ẩn để hỗ trợ paste/xóa mượt) kèm nút gửi lại mã.
 * - Ai gọi / Nơi sử dụng: Màn hình Quên mật khẩu (`ForgotPasswordScreen`) trong feature `auth` của `mobile`.
 * - Luồng dữ liệu: Nhận `otp`, `onChangeOtp`, `onResend` và `isLoading` từ cha -> lọc chỉ giữ ký tự số 0–9 (tối đa 6 số) trước khi báo lên cha.
 */

import React, { useRef, useState, useEffect } from 'react';
import {
  View,
  TextInput,
  TouchableOpacity,
  Text,
  StyleSheet,
  Pressable,
} from 'react-native';

/** Props cấu hình cho bước nhập mã OTP khôi phục mật khẩu. */
interface ForgotOtpStepProps {
  /** Chuỗi mã OTP hiện tại (tối đa 6 chữ số). */
  otp: string;
  /** Callback cập nhật mã OTP khi người dùng nhập hoặc dán. */
  onChangeOtp: (otp: string) => void;
  /** Màu nhấn chủ đạo của viền ô đang focus và nút gửi lại mã. */
  primaryColor: string;
  /** Callback yêu cầu gửi lại mã xác minh mới. */
  onResend: () => void;
  /** Trạng thái đang gọi API, dùng để khóa nút gửi lại mã. */
  isLoading: boolean;
}

/** Hiển thị 6 ô nhập mã OTP cùng nút gửi lại mã xác minh. */
export const ForgotOtpStep: React.FC<ForgotOtpStepProps> = ({
  otp,
  onChangeOtp,
  primaryColor,
  onResend,
  isLoading,
}) => {
  // Ref trỏ tới TextInput ẩn để kích hoạt bàn phím số khi chạm vào dãy ô OTP
  const inputRef = useRef<any>(null);
  const [isFocused, setIsFocused] = useState(false);

  // Tự động focus vào ô nhập mã OTP sau 150ms khi bước xác thực hiển thị và dọn timer lúc unmount
  useEffect(() => {
    // Tự động focus khi màn hình hiển thị
    const timer = setTimeout(() => {
      inputRef.current?.focus();
    }, 150);
    return () => clearTimeout(timer);
  }, []);

  /** Focus vào ô nhập ẩn khi người dùng chạm vào bất kỳ ô OTP nào. */
  const handleContainerPress = () => {
    inputRef.current?.focus();
  };

  return (
    <View>
      {/* Dãy 6 ô hiển thị từng chữ số của mã OTP */}
      <Pressable onPress={handleContainerPress} style={styles.otpRow}>
        {[0, 1, 2, 3, 4, 5].map((index) => {
          const char = otp[index] || '';
          // Ô đang được gõ là ô trống đầu tiên hoặc ô cuối khi đã gõ đủ 6 số
          const isActive =
            isFocused &&
            (otp.length === index || (index === 5 && otp.length === 6));

          return (
            <View
              key={index}
              style={[
                styles.otpBox,
                isActive && [styles.otpBoxActive, { borderColor: primaryColor }],
              ]}
            >
              <Text style={styles.otpText}>{char}</Text>
            </View>
          );
        })}

        {/* Input ẩn phía trên để nhận trực tiếp toàn bộ phím số, xóa lùi và paste mà không bị delay hoặc nhảy lệch ô */}
        <TextInput
          ref={inputRef}
          value={otp}
          onChangeText={(text) => {
            // Chỉ giữ lại ký tự số và giới hạn đúng 6 chữ số
            const cleaned = text.replace(/[^0-9]/g, '').slice(0, 6);
            onChangeOtp(cleaned);
          }}
          keyboardType="number-pad"
          maxLength={6}
          onFocus={() => setIsFocused(true)}
          onBlur={() => setIsFocused(false)}
          style={styles.hiddenInput}
          caretHidden
          autoFocus
        />
      </Pressable>

      {/* Nút yêu cầu gửi lại mã xác minh OTP */}
      <TouchableOpacity
        style={styles.resend}
        onPress={onResend}
        disabled={isLoading}
      >
        <Text style={[styles.link, { color: primaryColor }]}>
          Gửi lại mã xác minh
        </Text>
      </TouchableOpacity>
    </View>
  );
};

const styles = StyleSheet.create({
  otpRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingHorizontal: 0,
    marginBottom: 20,
    position: 'relative',
  },
  otpBox: {
    width: 48,
    height: 64,
    borderWidth: 1,
    borderColor: '#E5E5E5',
    borderRadius: 13,
    backgroundColor: '#FFFFFF',
    justifyContent: 'center',
    alignItems: 'center',
  },
  otpBoxActive: {
    borderWidth: 2,
  },
  otpText: {
    fontSize: 24,
    fontWeight: '700',
    color: '#2F2F2F',
    textAlign: 'center',
  },
  hiddenInput: {
    position: 'absolute',
    top: 0,
    left: 0,
    width: '100%',
    height: '100%',
    opacity: 0.01,
    fontSize: 1,
    color: 'transparent',
  },
  resend: {
    alignItems: 'flex-start',
    marginBottom: 14,
  },
  link: {
    fontSize: 16,
    fontWeight: '500',
  },
});
