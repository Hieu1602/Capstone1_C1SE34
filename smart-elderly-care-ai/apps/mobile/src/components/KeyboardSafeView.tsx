/**
 * TỔNG QUAN FILE: KeyboardSafeView.tsx (apps/mobile/src/components)
 * - Vai trò: Khung bọc chuẩn chống bàn phím đè lên ô nhập liệu và bảng modal trên cả Android và iOS.
 * - Cách hoạt động:
 *   + Trên iOS: dùng `KeyboardAvoidingView` (`behavior="padding"`).
 *   + Trên Android trong `<Modal>` (`mode="modal"`): Android Modal không tự co theo `adjustResize`, nên tự cộng `paddingBottom` theo `useKeyboardHeight()` để đẩy bảng/ô nhập lên trên bàn phím.
 *   + Trên Android ở màn hình thường (`mode="screen"`): kiểm tra xem cửa sổ đã tự co theo `adjustResize` chưa; nếu chưa (do chế độ immersive/edge-to-edge), tự bù `paddingBottom` như màn hình Chat AI.
 */

import React, { useEffect, useMemo, useRef } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  StyleProp,
  ViewStyle,
  useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useKeyboardHeight } from '../hooks/useKeyboardHeight';

export type KeyboardSafeMode = 'modal' | 'screen';

interface AndroidPaddingParams {
  platformOS: string;
  keyboardHeight: number;
  windowHeight: number;
  baselineHeight: number;
  bottomInset: number;
  mode: KeyboardSafeMode;
  extraAndroidOffset?: number;
}

/** Tính khoảng đệm đáy cần cộng thêm trên Android để bàn phím không che ô nhập hoặc nút hành động. */
export function computeAndroidKeyboardPadding({
  platformOS,
  keyboardHeight,
  windowHeight,
  baselineHeight,
  bottomInset,
  mode,
  extraAndroidOffset,
}: AndroidPaddingParams): number {
  if (platformOS !== 'android' || keyboardHeight <= 0) {
    return 0;
  }
  const offset = extraAndroidOffset ?? Math.max(bottomInset, 12);
  if (mode === 'modal') {
    return keyboardHeight + offset;
  }
  const shrankBy = Math.max(0, baselineHeight - windowHeight);
  if (shrankBy >= keyboardHeight * 0.5) {
    return 0;
  }
  return keyboardHeight + offset;
}

export interface KeyboardSafeViewProps {
  children: React.ReactNode;
  /** `'modal'` cho `<Modal>` (luôn đẩy trên Android); `'screen'` cho màn hình thường. Mặc định `'modal'`. */
  mode?: KeyboardSafeMode;
  /** Bù chiều cao header iOS (`KeyboardAvoidingView.keyboardVerticalOffset`). */
  iosVerticalOffset?: number;
  /** Khoảng thở tùy chỉnh phía trên bàn phím trên Android. */
  extraAndroidOffset?: number;
  style?: StyleProp<ViewStyle>;
}

/**
 * Container đẩy nội dung/modal lên phía trên bàn phím điện thoại đồng nhất trên Android & iOS.
 */
export const KeyboardSafeView: React.FC<KeyboardSafeViewProps> = ({
  children,
  mode = 'modal',
  iosVerticalOffset = 0,
  extraAndroidOffset,
  style,
}) => {
  const keyboardHeight = useKeyboardHeight();
  const insets = useSafeAreaInsets();
  const { height: windowHeight } = useWindowDimensions();
  const baselineHeightRef = useRef(windowHeight);

  useEffect(() => {
    if (keyboardHeight === 0 && windowHeight > 0) {
      baselineHeightRef.current = windowHeight;
    }
  }, [keyboardHeight, windowHeight]);

  const androidPaddingBottom = useMemo(
    () =>
      computeAndroidKeyboardPadding({
        platformOS: Platform.OS,
        keyboardHeight,
        windowHeight,
        baselineHeight: baselineHeightRef.current,
        bottomInset: insets.bottom,
        mode,
        extraAndroidOffset,
      }),
    [keyboardHeight, windowHeight, insets.bottom, mode, extraAndroidOffset]
  );

  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      keyboardVerticalOffset={Platform.OS === 'ios' ? iosVerticalOffset : 0}
      style={[
        { flex: 1 },
        style,
        androidPaddingBottom > 0 ? { paddingBottom: androidPaddingBottom } : null,
      ]}
    >
      {children}
    </KeyboardAvoidingView>
  );
};
