/**
 * TỔNG QUAN FILE: HouseInviteCard.tsx (apps/doctor-web/src/components/dashboard)
 * - Vai trò: Thẻ hiển thị lời mời tham gia theo dõi sức khỏe một hộ gia đình dành cho Bác sĩ gia đình, kèm nút Đồng ý / Từ chối.
 * - Ai gọi / Nơi sử dụng: Trang Bảng điều khiển (Dashboard) và Thông báo trên `doctor-web`.
 * - Luồng dữ liệu: Nhận đối tượng `invite` -> gọi `onRespond(invite.id, action)` và khóa nút trong lúc chờ API phản hồi.
 */
import React, { useState } from 'react';
import { HouseInvite } from '../../types';
import { Home, CheckCircle2, XCircle, Loader2 } from 'lucide-react';

/** Props đầu vào cho thẻ lời mời gia đình `HouseInviteCard`. */
interface HouseInviteCardProps {
  /** Thông tin lời mời bác sĩ tham gia hộ gia đình. */
  invite: HouseInvite;
  /** Callback bất đồng bộ gửi phản hồi chấp nhận hoặc từ chối lời mời. */
  onRespond: (inviteId: string, action: 'accept' | 'reject') => Promise<void>;
}

/**
 * Thẻ hiển thị lời mời phụ trách hộ gia đình kèm nút Chấp nhận hoặc Từ chối có trạng thái tải riêng biệt.
 *
 * @param props.invite - Dữ liệu lời mời từ chủ hộ.
 * @param props.onRespond - Hàm xử lý phản hồi `'accept'` hoặc `'reject'`.
 */
export const HouseInviteCard: React.FC<HouseInviteCardProps> = ({ invite, onRespond }) => {
  const [loadingAction, setLoadingAction] = useState<'accept' | 'reject' | null>(null);

  /**
   * Gửi phản hồi chấp nhận hoặc từ chối lời mời lên máy chủ và đảm bảo tắt spinner khi hoàn tất.
   */
  const handleAction = async (action: 'accept' | 'reject') => {
    setLoadingAction(action);
    // Bọc lệnh phản hồi lời mời để đảm bảo tắt trạng thái loading trong finally khi xong hoặc lỗi
    try {
      await onRespond(invite.id, action);
    } finally {
      setLoadingAction(null);
    }
  };

  return (
    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 rounded-2xl border border-amber-200/80 bg-amber-50/60 p-4 transition-all hover:bg-amber-50 dark:border-amber-900/40 dark:bg-amber-950/20 dark:hover:bg-amber-950/30">
      <div className="flex items-start space-x-3.5">
        <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-amber-100 text-amber-700 shadow-xs dark:bg-amber-900/50 dark:text-amber-300">
          <Home className="h-5 w-5" />
        </div>
        <div>
          <div className="flex items-center space-x-2">
            <h4 className="text-sm font-bold text-slate-900 dark:text-white">
              Lời mời Bác sĩ gia đình
            </h4>
            <span className="rounded-full bg-amber-200/60 px-2 py-0.5 text-[10px] font-bold text-amber-800 dark:bg-amber-900/60 dark:text-amber-300">
              Chờ xác nhận
            </span>
          </div>
          <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-300">
            {invite.message ||
              `Chủ hộ ${invite.inviter_name || 'Gia đình'} đã gửi lời mời bạn phụ trách theo dõi sức khỏe cho ${invite.house_name}.`}
          </p>
        </div>
      </div>

      <div className="flex items-center space-x-2.5 self-end sm:self-auto shrink-0">
        {/* Nút Từ chối */}
        <button
          onClick={() => handleAction('reject')}
          disabled={loadingAction !== null}
          className="flex items-center space-x-1.5 rounded-xl border border-rose-200 bg-white px-3.5 py-2 text-xs font-semibold text-rose-600 transition-colors hover:bg-rose-50 disabled:opacity-50 dark:border-rose-900/60 dark:bg-slate-800 dark:text-rose-300 dark:hover:bg-rose-950/30"
        >
          {loadingAction === 'reject' ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <XCircle className="h-3.5 w-3.5" />
          )}
          <span>Từ chối</span>
        </button>

        {/* Nút Đồng ý vào nhà */}
        <button
          onClick={() => handleAction('accept')}
          disabled={loadingAction !== null}
          className="flex items-center space-x-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-emerald-700 disabled:opacity-50"
        >
          {loadingAction === 'accept' ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <CheckCircle2 className="h-3.5 w-3.5" />
          )}
          <span>Đồng ý vào nhà</span>
        </button>
      </div>
    </div>
  );
};

