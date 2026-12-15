/**
 * TỔNG QUAN FILE: SlideRightModal.tsx (apps/mobile/src/features/auth/components/settings)
 * - Vai trò: Component container dùng chung bọc `<Modal>` của React Native với hiệu ứng trượt từ cạnh phải sang trái giống chuyển màn hình native.
 * - Ai gọi / Nơi sử dụng: Hầu hết các modal cài đặt/hồ sơ (`GeneralSettingsModal`, `SecurityCenterModal`, `AboutAppModal`...) trong `mobile`.
 * - Luồng dữ liệu: Điều phối `Animated.timing` trên `translateX` theo prop `visible` và chỉ unmount `<Modal>` sau khi animation đóng chạy xong.
 */

import React, { useEffect, useRef, useState } from "react";
import {
  Modal,
  StyleSheet,
  Animated,
  Easing,
  useWindowDimensions,
  ViewStyle,
  StyleProp,
  Platform,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { KeyboardSafeView } from "../../../../components/KeyboardSafeView";

/** Props của wrapper modal trượt ngang. */
interface SlideRightModalProps {
  /** Điều khiển trạng thái mở/đóng modal. */
  visible: boolean;
  /** Callback gọi khi người dùng nhấn nút Back vật lý trên Android. */
  onClose: () => void;
  /** Nội dung màn hình hiển thị bên trong modal. */
  children: React.ReactNode;
  /** Bật/tắt màu nền Dark Mode cho container và SafeAreaView. */
  isDarkMode?: boolean;
  /** Style tùy chỉnh bổ sung cho container trượt. */
  containerStyle?: StyleProp<ViewStyle>;
}

/**
 * Component bọc `<Modal>` của React Native kèm animation `translateX` trượt từ cạnh phải
 * (giống chuyển trang stack native) và đợi hoàn tất animation đóng trước khi unmount.
 */
export const SlideRightModal: React.FC<SlideRightModalProps> = ({
  visible,
  onClose,
  children,
  isDarkMode,
  containerStyle,
}) => {
  const { width } = useWindowDimensions();
  const screenWidth = width || 450;

  // `rendered` giữ Modal mount trong lúc chạy animation trượt ra; `renderedRef` tránh stale closure
  const [rendered, setRendered] = useState(visible);
  const renderedRef = useRef(visible);
  const translateX = useRef(new Animated.Value(visible ? 0 : screenWidth)).current;

  // Điều khiển animation trượt ngang mở đóng modal đồng bộ với prop visible và đợi 2 frame khi mount
  useEffect(() => {
    let raf1: number | null = null;
    let raf2: number | null = null;
    let cancelled = false;

    if (visible) {
      // Đưa về ngoài mép phải rồi đợi 2 frame để native Modal mount xong trước khi trượt vào
      translateX.stopAnimation();
      translateX.setValue(screenWidth);
      renderedRef.current = true;
      setRendered(true);

      // Đợi Modal gắn vào native tree rồi mới chạy animation trượt từ phải sang trái mượt mà
      raf1 = requestAnimationFrame(() => {
        raf2 = requestAnimationFrame(() => {
          if (cancelled) return;
          Animated.timing(translateX, {
            toValue: 0,
            duration: 250,
            easing: Easing.out(Easing.cubic),
            useNativeDriver: Platform.OS !== "web",
          }).start();
        });
      });
    } else if (renderedRef.current) {
      // Chạy animation trượt ra mép phải, chỉ unmount Modal khi animation kết thúc
      translateX.stopAnimation();
      Animated.timing(translateX, {
        toValue: screenWidth,
        duration: 210,
        easing: Easing.in(Easing.cubic),
        useNativeDriver: Platform.OS !== "web",
      }).start(({ finished }) => {
        if (finished && !cancelled) {
          renderedRef.current = false;
          setRendered(false);
        }
      });
    }

    return () => {
      cancelled = true;
      if (raf1 !== null) cancelAnimationFrame(raf1);
      if (raf2 !== null) cancelAnimationFrame(raf2);
    };
  }, [visible, screenWidth, translateX]);

  // Không render cây Modal khi cả cờ rendered và visible đều false nhằm giải phóng tài nguyên hiển thị
  if (!rendered && !visible) {
    return null;
  }

  return (
    <Modal
      transparent
      statusBarTranslucent
      visible={rendered}
      animationType="none"
      onRequestClose={onClose}
    >
      <Animated.View
        style={[
          styles.container,
          {
            backgroundColor: isDarkMode ? "#0B0F19" : "#FFFFFF",
            transform: [{ translateX }],
          },
          containerStyle,
        ]}
      >
        <SafeAreaView
          edges={["top", "bottom"]}
          style={[
            styles.safeArea,
            { backgroundColor: isDarkMode ? "#0B0F19" : "#FFFFFF" },
          ]}
        >
          <KeyboardSafeView mode="modal" style={{ flex: 1 }}>
            {children}
          </KeyboardSafeView>
        </SafeAreaView>
      </Animated.View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    width: "100%",
    height: "100%",
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
  },
  safeArea: {
    flex: 1,
  },
});
