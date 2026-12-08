/**
 * TỔNG QUAN FILE: EventDetailScreen.tsx (features/alerts/screens)
 * - Vai trò: Wrapper re-export `IncidentDetailScreen` dưới tên cũ `EventDetailScreen` để giữ tương thích cho các router/deep-link cũ.
 * - Nơi sử dụng: Các màn hình hoặc cấu hình điều hướng tham chiếu route `EventDetail`.
 * - Luồng dữ liệu: Chuyển tiếp toàn bộ props (`route`, `navigation`) thẳng vào `IncidentDetailScreen`.
 */

import IncidentDetailScreen from './IncidentDetailScreen';

export default IncidentDetailScreen;
export { IncidentDetailScreen };

