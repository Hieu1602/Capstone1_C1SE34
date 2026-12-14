/**
 * TỔNG QUAN FILE: Tiện ích chuẩn hóa hành vi nút quay lại (Header Back) trong React Navigation.
 * - Vai trò: Giải quyết các tình huống quay lại màn hình nguồn khi người dùng nhảy chéo giữa các Tab
 *   hoặc đi thẳng vào màn hình con từ thông báo/shortcut.
 * - Ai gọi / Nơi sử dụng: Các màn hình chi tiết có nút Back tùy biến trên header trong Mobile App.
 * - Luồng dữ liệu / Cách hoạt động:
 *   1. Kiểm tra route.params.from và lịch sử routes hiện tại để ưu tiên quay về đúng nguồn mở.
 *   2. Xử lý riêng trường hợp đang lồng trong Main Tab vs màn hình Stack ngoài, nếu còn lịch sử
 *      hợp lệ thì gọi goBack(), ngược lại fallback về màn hình mặc định (mặc định 'Home').
 */
// navigationHelpers.ts
// Tiện ích chuẩn hóa điều hướng quay lại (Back) từ các màn hình con hoặc Tab

/**
 * Chuẩn hóa thao tác quay lại (Back) trên Header của các màn hình:
 * - Ưu tiên kiểm tra `route?.params?.from`: nếu trước đó vừa mở từ màn hình nguồn (VD: 'Profile')
 *   thì quay lại đúng màn hình nguồn đó thay vì nhảy về Home.
 * - Với Tab Screen (VD: Devices, Alerts), ưu tiên pop lịch sử Tab khi lịch sử khớp để tránh
 *   lưu lại vòng lặp lịch sử và xóa param `from` cũ.
 */
/**
 * Xử lý sự kiện nhấn nút Back trên header để đưa người dùng về đúng màn hình hoặc tab xuất phát.
 * @param navigation Đối tượng navigation của màn hình hiện tại.
 * @param route Đối tượng route có thể chứa tham số `params.from` đánh dấu màn hình nguồn.
 * @param fallbackScreen Tên màn hình mặc định nếu không tìm thấy đường quay lại (mặc định `'Home'`).
 * @param isNestedMainScreen Cờ cho biết màn hình có nằm lồng trong nhánh `Main` Tab Navigator hay không.
 */
const MAIN_TAB_SCREENS = new Set(['Home', 'Devices', 'Alerts', 'Profile']);

export function handleHeaderBack(
  navigation: any,
  route?: any,
  fallbackScreen: string = 'Home',
  isNestedMainScreen: boolean = false
) {
  const fromScreen = route?.params?.from;

  if (fromScreen) {
    navigation?.setParams?.({ from: undefined });

    // Lấy trạng thái stack navigation hiện tại để kiểm tra tuyến trước đó và khả năng goBack()
    const state = navigation?.getState?.();
    const history = state?.history;
    if (Array.isArray(history) && history.length >= 2) {
      const prevItem = history[history.length - 2];
      const prevRoute = state?.routes?.find((r: any) => r.key === prevItem?.key);
      if (prevRoute?.name === fromScreen) {
        navigation.goBack();
        return;
      }
    }

    // Xử lý quay lại riêng cho màn hình lồng trong Main nhằm pop stack hoặc chuyển đúng tab nguồn trước đó.
    if (isNestedMainScreen) {
      // Quay lại màn hình trước nếu stack còn lịch sử; chỉ bọc 'Main' khi fromScreen thực sự là một tab trong MainTabNavigator.
      if (navigation?.canGoBack?.()) {
        navigation.goBack();
      } else if (MAIN_TAB_SCREENS.has(fromScreen)) {
        navigation?.navigate?.('Main', { screen: fromScreen });
      } else {
        navigation?.navigate?.(fromScreen);
      }
      return;
    }

    navigation?.navigate?.(fromScreen);
    return;
  }

  // Ưu tiên pop trang trước, nếu hết lịch sử thì điều hướng về màn hình dự phòng trong Main hoặc root navigator.
  if (navigation?.canGoBack?.()) {
    navigation.goBack();
  } else if (isNestedMainScreen) {
    navigation?.navigate?.('Main', { screen: fallbackScreen });
  } else {
    navigation?.navigate?.(fallbackScreen);
  }
}
