/**
 * TỔNG QUAN FILE: PrescriptionOrderInlineBody.tsx (apps/doctor-web/src/components/clinical/prescriptions)
 * - Vai trò: Phần nội dung xổ xuống trong ngăn kéo bệnh nhân để xem chi tiết từng toa thuốc, bật/tắt nhắc loa, sửa metadata đơn, sửa/xóa từng thuốc và thêm thuốc mới.
 * - Ai gọi / Nơi sử dụng: Ngăn kéo chi tiết bệnh nhân (`PatientDetailDrawer`) trong `doctor-web`.
 * - Luồng dữ liệu: Nhận một `PrescriptionGroup<PrescriptionItem>` -> gọi các API cập nhật/xóa của `doctorApi` và thông báo `onRefresh` / `onGroupDeleted` để đồng bộ lại danh sách đơn.
 */

import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertCircle, Calendar, Check, Clock, Pencil, Plus, Trash2, Volume2, X } from 'lucide-react';
import { PrescriptionItem } from '../../../types';
import { doctorApi } from '../../../services/api';
import {
  DOSAGE_OPTIONS,
  FREQUENCY_OPTIONS,
  INPUT_CLS,
  PRESET_TIMES,
  QUANTITY_OPTIONS,
  PrescriptionGroup,
  buildDailyDoseSchedule,
  createEmptyMed,
  formatRxDateRange,
  formatSessionTimeLabel,
  parseCustomTime,
} from './prescriptionHelpers';

/** Props đầu vào cho phần chi tiết đơn thuốc xổ xuống `PrescriptionOrderInlineBody`. */
interface PrescriptionOrderInlineBodyProps {
  /** ID bệnh nhân sở hữu đơn thuốc. */
  patientId?: string;
  /** Nhóm các mục thuốc thuộc cùng một đơn thuốc. */
  group: PrescriptionGroup<PrescriptionItem>;
  /** Callback tải lại danh sách đơn thuốc sau khi chỉnh sửa hoặc thêm thuốc. */
  onRefresh?: () => void;
  /** Callback khi xóa toàn bộ đơn thuốc. */
  onGroupDeleted?: () => void;
}

/** Chuyển chuỗi ngày ISO sang `YYYY-MM-DD` để đổ vào `<input type="date">`. */
const toYmd = (iso?: string | null): string => {
  if (!iso) return '';
  const m = String(iso).match(/^(\d{4}-\d{2}-\d{2})/);
  if (m) return m[1];
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** Tách bỏ phần `(Dặn dò: ...)` khỏi chuỗi hướng dẫn dùng thuốc riêng của từng thuốc. */
const stripGeneralNote = (instr?: string | null): string =>
  String(instr || '')
    .replace(/\s*\(Dặn dò:\s*[^)]*\)/gi, '')
    .trim();

/** Ghép hướng dẫn dùng thuốc riêng với phần ghi chú dặn dò chung của cả đơn. */
const mergeInstructionWithNote = (baseInstr: string, note: string): string => {
  const cleanBase = stripGeneralNote(baseInstr);
  const cleanNote = note.trim();
  if (!cleanNote) return cleanBase;
  return cleanBase ? `${cleanBase} (Dặn dò: ${cleanNote})` : `(Dặn dò: ${cleanNote})`;
};

/**
 * Giao diện xổ xuống cho phép bác sĩ xem, sửa thông tin toa thuốc, bật/tắt nhắc loa và quản lý từng loại thuốc trong toa.
 *
 * @param props - ID bệnh nhân, dữ liệu nhóm đơn thuốc và các callback làm mới.
 */
export const PrescriptionOrderInlineBody: React.FC<PrescriptionOrderInlineBodyProps> = ({
  patientId,
  group,
  onRefresh,
  onGroupDeleted,
}) => {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [confirmTarget, setConfirmTarget] = useState<
    | { type: 'group' }
    | { type: 'med'; med: PrescriptionItem }
    | null
  >(null);

  // Tự động ẩn thông báo thao tác đơn thuốc thành công sau 3,5 giây và dọn timer khi trạng thái đổi.
  useEffect(() => {
    if (!successMsg) return;
    const t = setTimeout(() => setSuccessMsg(null), 3500);
    return () => clearTimeout(t);
  }, [successMsg]);

  // Chỉnh sửa metadata của đơn (tên đơn, dặn dò, ngày bắt đầu, ngày kết thúc)
  const [isEditingMeta, setIsEditingMeta] = useState(false);
  const [metaTitle, setMetaTitle] = useState(group.title);
  const [metaNotes, setMetaNotes] = useState(group.generalNotes || '');
  const [metaStartDate, setMetaStartDate] = useState(toYmd(group.startDate || group.createdAt));
  const [metaEndDate, setMetaEndDate] = useState(toYmd(group.endDate));

  // Chỉnh sửa từng thuốc
  const [editingMedId, setEditingMedId] = useState<string | null>(null);
  const [medName, setMedName] = useState('');
  const [medQty, setMedQty] = useState('');
  const [medDosage, setMedDosage] = useState('');
  const [medFreq, setMedFreq] = useState('');
  const [medTimes, setMedTimes] = useState<string[]>(['08:00']);
  const [medInstr, setMedInstr] = useState('');
  const [customTimeInput, setCustomTimeInput] = useState('');

  // Thêm thuốc mới vào đơn hiện tại
  const [isAddingMed, setIsAddingMed] = useState(false);
  const [newMed, setNewMed] = useState(createEmptyMed);
  const [newCustomTime, setNewCustomTime] = useState('');

  const dateRangeText = formatRxDateRange(group.startDate, group.endDate, group.createdAt);
  const dailySchedule = buildDailyDoseSchedule(group.items);
  const allSpeakerOn = group.items.every((m) => m.enable_speaker_reminder);

  // Mở chế độ sửa tên đơn, lời dặn và thời gian điều trị, đồng thời đóng các form sửa thuốc đang mở.
  const openMetaEditor = () => {
    setMetaTitle(group.title);
    setMetaNotes(group.generalNotes || '');
    setMetaStartDate(toYmd(group.startDate || group.createdAt));
    setMetaEndDate(toYmd(group.endDate));
    setIsEditingMeta(true);
    setEditingMedId(null);
    setIsAddingMed(false);
  };

  // Chặn thao tác trùng khi đang xử lý, kiểm tra tên đơn thuốc và lưu thay đổi metadata cho cả nhóm thuốc.
  const handleSaveMeta = async () => {
    if (!patientId || busyId) return;
    // Chặn lưu thông tin chung đơn thuốc và báo lỗi ngay nếu bác sĩ để trống tên đơn hoặc chẩn đoán.
    if (!metaTitle.trim()) {
      setErrorMsg('Vui lòng nhập tên đơn / chẩn đoán.');
      return;
    }
    setErrorMsg(null);
    setBusyId('save-meta');
    // Cập nhật đồng loạt metadata các thuốc trong đơn qua API và bắt lỗi nếu lưu thất bại.
    try {
      const startIso = metaStartDate ? new Date(`${metaStartDate}T08:00:00`).toISOString() : undefined;
      const endIso = metaEndDate ? new Date(`${metaEndDate}T23:59:59`).toISOString() : undefined;
      await Promise.all(
        group.items.map((rx) =>
          doctorApi.updatePrescription(patientId, rx.id, {
            diagnosis: metaTitle.trim(),
            instructions: mergeInstructionWithNote(rx.instructions, metaNotes),
            ...(startIso ? { start_date: startIso } : {}),
            ...(endIso ? { end_date: endIso } : {}),
          })
        )
      );
      setIsEditingMeta(false);
      setSuccessMsg('Đã lưu thông tin đơn thuốc.');
      onRefresh?.();
    } catch {
      setErrorMsg('Không thể cập nhật thông tin đơn thuốc.');
    } finally {
      setBusyId(null);
    }
  };

  // Nạp dữ liệu thuốc cần sửa vào form cục bộ với giá trị mặc định an toàn và đóng các editor khác.
  const openMedEditor = (rx: PrescriptionItem) => {
    setEditingMedId(rx.id);
    setMedName(rx.medication_name || '');
    setMedQty(rx.quantity || '30 viên');
    setMedDosage(rx.dosage || '1 viên/lần');
    setMedFreq(rx.frequency || 'Hàng ngày');
    setMedTimes(rx.schedule_times && rx.schedule_times.length > 0 ? [...rx.schedule_times] : ['08:00']);
    setMedInstr(stripGeneralNote(rx.instructions));
    setCustomTimeInput('');
    setIsEditingMeta(false);
    setIsAddingMed(false);
  };

  // Thêm hoặc bỏ giờ uống thuốc trong danh sách nhưng chặn bỏ giờ cuối cùng để luôn giữ ít nhất một mốc.
  const toggleTimeIn = (list: string[], setList: (v: string[]) => void, t: string) => {
    if (list.includes(t)) {
      if (list.length <= 1) return;
      setList(list.filter((x) => x !== t));
    } else {
      setList([...list, t].sort());
    }
  };

  // Phân tích chuỗi giờ uống thuốc tự nhập, báo lỗi nếu sai định dạng hoặc thêm giờ mới vào danh sách.
  const addCustomTimeTo = (
    raw: string,
    list: string[],
    setList: (v: string[]) => void,
    clearInput: () => void
  ) => {
    const parsed = parseCustomTime(raw);
    // Dừng thêm giờ uống thuốc và hiển thị thông báo lỗi ngay khi chuỗi giờ nhập vào không đúng chuẩn HH:mm.
    if (parsed.error) {
      setErrorMsg(parsed.error);
      return;
    }
    setErrorMsg(null);
    if (parsed.formatted && !list.includes(parsed.formatted)) {
      setList([...list, parsed.formatted].sort());
    }
    clearInput();
  };

  // Kiểm tra tên thuốc, khóa nút tránh gửi trùng và gọi API lưu chỉnh sửa cho một thuốc trong đơn.
  const handleSaveMed = async (rx: PrescriptionItem) => {
    if (!patientId || busyId) return;
    // Ngăn gọi API cập nhật thuốc và hiện thông báo lỗi nếu người dùng xóa trống tên thuốc.
    if (!medName.trim()) {
      setErrorMsg('Vui lòng nhập tên thuốc.');
      return;
    }
    setErrorMsg(null);
    setBusyId(`save-${rx.id}`);
    // Gọi API cập nhật thông tin thuốc, làm mới danh sách khi thành công và bắt lỗi mạng để báo người dùng.
    try {
      await doctorApi.updatePrescription(patientId, rx.id, {
        medication_name: medName.trim(),
        quantity: medQty.trim() || undefined,
        dosage: medDosage.trim() || '1 viên/lần',
        frequency: medFreq.trim() || 'Hàng ngày',
        schedule_times: medTimes,
        instructions: mergeInstructionWithNote(medInstr, group.generalNotes || ''),
      });
      setEditingMedId(null);
      setSuccessMsg('Đã cập nhật thông tin thuốc.');
      onRefresh?.();
    } catch {
      setErrorMsg('Không thể cập nhật thuốc.');
    } finally {
      setBusyId(null);
    }
  };

  // Xác thực tên thuốc mới, chống bấm lưu nhiều lần và gửi yêu cầu thêm thuốc vào đơn hiện tại.
  const handleAddMedToOrder = async () => {
    if (!patientId || busyId) return;
    // Chặn tạo thuốc mới trong đơn và hiển thị lỗi khi trường tên thuốc đang bị bỏ trống.
    if (!newMed.medication_name.trim()) {
      setErrorMsg('Vui lòng nhập tên thuốc.');
      return;
    }
    setErrorMsg(null);
    setBusyId('add-med');
    // Gọi API thêm thuốc mới vào đơn, đặt lại form khi xong và bắt lỗi nếu server từ chối yêu cầu.
    try {
      await doctorApi.createPrescription(patientId, {
        diagnosis: group.title,
        medication_name: newMed.medication_name.trim(),
        quantity: newMed.quantity.trim() || '30 viên',
        dosage: newMed.dosage.trim() || '1 viên/lần',
        frequency: newMed.frequency.trim() || 'Hàng ngày',
        schedule_times: newMed.schedule_times,
        instructions: mergeInstructionWithNote(newMed.instructions, group.generalNotes || ''),
        start_date: group.startDate || group.createdAt || new Date().toISOString(),
        ...(group.endDate ? { end_date: group.endDate } : {}),
        enable_speaker_reminder: allSpeakerOn,
      });
      setNewMed(createEmptyMed());
      setIsAddingMed(false);
      setSuccessMsg('Đã thêm thuốc vào đơn.');
      onRefresh?.();
    } catch {
      setErrorMsg('Không thể thêm thuốc vào đơn.');
    } finally {
      setBusyId(null);
    }
  };

  // Đảo trạng thái loa nhắc cho các thuốc chưa đồng bộ trong đơn để bật hoặc tắt nhắc loa cả đơn.
  const handleToggleGroupSpeaker = async () => {
    if (!patientId || busyId) return;
    setErrorMsg(null);
    setBusyId('group-speaker');
    // Gửi tuần tự yêu cầu bật tắt nhắc loa từng thuốc trong đơn và luôn giải phóng khóa busyId trong finally.
    try {
      for (const med of group.items) {
        if (Boolean(med.enable_speaker_reminder) === allSpeakerOn) {
          await doctorApi.togglePrescriptionReminder(patientId, med.id);
        }
      }
      setSuccessMsg(allSpeakerOn ? 'Đã tắt nhắc loa cho đơn thuốc.' : 'Đã bật nhắc loa cho đơn thuốc.');
      onRefresh?.();
    } finally {
      setBusyId(null);
    }
  };

  // Xử lý xác nhận xóa toàn bộ đơn thuốc hoặc từng thuốc lẻ và ngăn thao tác trùng khi đang gọi API.
  const handleConfirmDelete = async () => {
    if (!patientId || !confirmTarget || busyId) return;
    setErrorMsg(null);
    if (confirmTarget.type === 'group') {
      setBusyId('group-delete');
      // Xóa đồng loạt mọi thuốc thuộc đơn qua API và bắt lỗi nếu thất bại để đóng hộp thoại xác nhận.
      try {
        await Promise.all(group.items.map((m) => doctorApi.deletePrescription(patientId, m.id)));
        setConfirmTarget(null);
        onGroupDeleted?.();
        onRefresh?.();
      } catch {
        setErrorMsg('Không thể xóa đơn thuốc.');
        setConfirmTarget(null);
      } finally {
        setBusyId(null);
      }
      return;
    }

    const med = confirmTarget.med;
    setBusyId(med.id);
    // Gọi API xóa một thuốc khỏi đơn, làm mới danh sách và luôn tắt trạng thái bận trong khối finally.
    try {
      await doctorApi.deletePrescription(patientId, med.id);
      setConfirmTarget(null);
      setSuccessMsg(`Đã xóa thuốc "${med.medication_name}".`);
      onRefresh?.();
      setConfirmTarget(null);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="border-t border-slate-100 dark:border-slate-800 px-4 pb-4 pt-3 space-y-3 bg-slate-50/50 dark:bg-[#131C31]/50">
      {errorMsg && (
        <div className="flex items-center justify-between gap-2 rounded-xl bg-rose-50 px-3 py-2 text-xs text-rose-700 border border-rose-200 dark:bg-rose-950/50 dark:border-rose-900 dark:text-rose-300">
          <div className="flex items-center gap-1.5">
            <AlertCircle className="h-3.5 w-3.5 shrink-0" />
            <span>{errorMsg}</span>
          </div>
          <button type="button" onClick={() => setErrorMsg(null)} className="cursor-pointer">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {successMsg && (
        <div className="flex items-center justify-between gap-2 rounded-xl bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-700 border border-emerald-200 dark:bg-emerald-950/50 dark:border-emerald-900 dark:text-emerald-300">
          <div className="flex items-center gap-1.5">
            <Check className="h-3.5 w-3.5 shrink-0" />
            <span>{successMsg}</span>
          </div>
          <button type="button" onClick={() => setSuccessMsg(null)} className="cursor-pointer">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
          {dateRangeText && (
            <span className="inline-flex items-center gap-1 font-semibold text-blue-600 dark:text-blue-400">
              <Calendar className="h-3.5 w-3.5 shrink-0" />
              {dateRangeText}
            </span>
          )}
        </div>

        {patientId && (
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={handleToggleGroupSpeaker}
              disabled={Boolean(busyId)}
              className={`flex items-center gap-1 rounded-xl px-2.5 py-1 text-[11px] font-semibold transition-colors cursor-pointer ${
                allSpeakerOn
                  ? 'bg-emerald-50 text-emerald-700 border border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800/60'
                  : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
              }`}
            >
              <Volume2 className="h-3.5 w-3.5" />
              <span>{allSpeakerOn ? 'Loa: Bật' : 'Loa: Tắt'}</span>
            </button>
            <button
              type="button"
              onClick={openMetaEditor}
              disabled={Boolean(busyId)}
              className="flex items-center gap-1 rounded-xl bg-sky-50 px-2.5 py-1 text-[11px] font-semibold text-sky-700 hover:bg-sky-100 border border-sky-200 dark:bg-sky-950/40 dark:text-sky-300 dark:border-sky-800/60 transition-colors cursor-pointer"
            >
              <Pencil className="h-3 w-3" />
              <span>Sửa đơn</span>
            </button>
            <button
              type="button"
              onClick={() => setConfirmTarget({ type: 'group' })}
              disabled={Boolean(busyId)}
              className="flex items-center gap-1 rounded-xl bg-rose-50 px-2.5 py-1 text-[11px] font-semibold text-rose-600 hover:bg-rose-100 dark:bg-rose-950/40 dark:text-rose-400 transition-colors cursor-pointer"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>Xóa đơn</span>
            </button>
          </div>
        )}
      </div>

      {isEditingMeta ? (
        <div className="rounded-xl border border-blue-200 dark:border-blue-800 bg-white dark:bg-[#0F172A] p-3.5 space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-slate-900 dark:text-white">Chỉnh sửa thông tin đơn</span>
            <button
              type="button"
              onClick={() => setIsEditingMeta(false)}
              className="text-slate-400 hover:text-slate-600 cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-slate-500 mb-1">Tên đơn / Chẩn đoán (*)</label>
            <input
              type="text"
              value={metaTitle}
              onChange={(e) => setMetaTitle(e.target.value)}
              className={INPUT_CLS}
              placeholder="VD: Đau bụng, Tăng huyết áp..."
            />
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-slate-500 mb-1">Dặn dò của bác sĩ</label>
            <input
              type="text"
              value={metaNotes}
              onChange={(e) => setMetaNotes(e.target.value)}
              className={INPUT_CLS}
              placeholder="VD: Ăn nhạt, kiêng dầu mỡ..."
            />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="block text-[11px] font-semibold text-slate-500 mb-1">Ngày bắt đầu</label>
              <input
                type="date"
                value={metaStartDate}
                onChange={(e) => setMetaStartDate(e.target.value)}
                className={INPUT_CLS}
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-500 mb-1">Ngày kết thúc</label>
              <input
                type="date"
                value={metaEndDate}
                onChange={(e) => setMetaEndDate(e.target.value)}
                className={INPUT_CLS}
              />
            </div>
          </div>
        </div>
      ) : (
        group.generalNotes && (
          <p className="text-xs italic text-slate-600 dark:text-slate-300 bg-white dark:bg-[#0F172A] rounded-xl px-3 py-2 border border-slate-100 dark:border-slate-800">
            Dặn dò: {group.generalNotes}
          </p>
        )
      )}

      <div className="divide-y divide-slate-100 dark:divide-slate-800 rounded-xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-[#0F172A]">
        {group.items.map((rx, idx) => {
          const sessionCount = rx.schedule_times?.length || 1;
          const isEditingThis = editingMedId === rx.id;

          if (isEditingThis) {
            return (
              <div key={rx.id} className="p-3.5 space-y-2.5 bg-blue-50/30 dark:bg-blue-950/10">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-blue-700 dark:text-blue-300">
                    Sửa thuốc #{idx + 1}
                  </span>
                  <button
                    type="button"
                    onClick={() => setEditingMedId(null)}
                    className="text-slate-400 hover:text-slate-600 cursor-pointer"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-500 mb-1">Tên thuốc (*)</label>
                    <input
                      type="text"
                      value={medName}
                      onChange={(e) => setMedName(e.target.value)}
                      className={INPUT_CLS}
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-500 mb-1">Tổng số lượng</label>
                    <input
                      type="text"
                      list={`qty-opts-${rx.id}`}
                      value={medQty}
                      onChange={(e) => setMedQty(e.target.value)}
                      className={INPUT_CLS}
                    />
                    <datalist id={`qty-opts-${rx.id}`}>
                      {QUANTITY_OPTIONS.map((o) => (
                        <option key={o} value={o} />
                      ))}
                    </datalist>
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-500 mb-1">Liều dùng</label>
                    <input
                      type="text"
                      list={`dose-opts-${rx.id}`}
                      value={medDosage}
                      onChange={(e) => setMedDosage(e.target.value)}
                      className={INPUT_CLS}
                    />
                    <datalist id={`dose-opts-${rx.id}`}>
                      {DOSAGE_OPTIONS.map((o) => (
                        <option key={o} value={o} />
                      ))}
                    </datalist>
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-500 mb-1">Tần suất</label>
                    <input
                      type="text"
                      list={`freq-opts-${rx.id}`}
                      value={medFreq}
                      onChange={(e) => setMedFreq(e.target.value)}
                      className={INPUT_CLS}
                    />
                    <datalist id={`freq-opts-${rx.id}`}>
                      {FREQUENCY_OPTIONS.map((o) => (
                        <option key={o} value={o} />
                      ))}
                    </datalist>
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-slate-500 mb-1">Giờ uống thuốc</label>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {PRESET_TIMES.map(({ time, label }) => {
                      const active = medTimes.includes(time);
                      return (
                        <button
                          key={time}
                          type="button"
                          onClick={() => toggleTimeIn(medTimes, setMedTimes, time)}
                          className={`rounded-lg px-2 py-1 text-[11px] font-semibold border cursor-pointer ${
                            active
                              ? 'bg-blue-600 text-white border-blue-600'
                              : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                          }`}
                        >
                          {label}
                        </button>
                      );
                    })}
                    {medTimes
                      .filter((t) => !PRESET_TIMES.some((p) => p.time === t))
                      .map((t) => (
                        <button
                          key={t}
                          type="button"
                          onClick={() => toggleTimeIn(medTimes, setMedTimes, t)}
                          className="rounded-lg px-2 py-1 text-[11px] font-semibold bg-indigo-600 text-white border border-indigo-600 cursor-pointer"
                        >
                          {t} ×
                        </button>
                      ))}
                  </div>
                  <div className="mt-1.5 flex items-center gap-1.5">
                    <input
                      type="text"
                      value={customTimeInput}
                      onChange={(e) => setCustomTimeInput(e.target.value)}
                      placeholder="Giờ khác (VD: 09:30)"
                      className={`${INPUT_CLS} max-w-[160px]`}
                    />
                    <button
                      type="button"
                      onClick={() =>
                        addCustomTimeTo(customTimeInput, medTimes, setMedTimes, () => setCustomTimeInput(''))
                      }
                      className="rounded-xl bg-slate-100 dark:bg-slate-800 px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 dark:text-slate-200 cursor-pointer"
                    >
                      + Giờ
                    </button>
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-slate-500 mb-1">Cách dùng</label>
                  <input
                    type="text"
                    value={medInstr}
                    onChange={(e) => setMedInstr(e.target.value)}
                    className={INPUT_CLS}
                  />
                </div>

                <div className="flex justify-end gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => setEditingMedId(null)}
                    className="rounded-xl border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-semibold text-slate-600 dark:text-slate-300 cursor-pointer"
                  >
                    Hủy
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSaveMed(rx)}
                    disabled={busyId === `save-${rx.id}`}
                    className="inline-flex items-center gap-1 rounded-xl bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 cursor-pointer disabled:opacity-60"
                  >
                    <Check className="h-3.5 w-3.5" />
                    <span>{busyId === `save-${rx.id}` ? 'Đang lưu...' : 'Lưu thuốc'}</span>
                  </button>
                </div>
              </div>
            );
          }

          return (
            <div key={rx.id} className="p-3 space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold text-slate-900 dark:text-white">
                  {idx + 1}. {rx.medication_name}
                </span>
                <div className="flex items-center gap-1.5 shrink-0">
                  {rx.quantity && (
                    <span className="rounded-md bg-blue-50 px-2 py-0.5 text-[10.5px] font-bold text-blue-700 border border-blue-200 dark:bg-blue-950/50 dark:text-blue-300 dark:border-blue-900/60">
                      Tổng: {rx.quantity}
                    </span>
                  )}
                  {patientId && (
                    <>
                      <button
                        type="button"
                        onClick={() => openMedEditor(rx)}
                        disabled={Boolean(busyId)}
                        className="rounded-lg p-1 text-slate-400 hover:bg-sky-50 hover:text-sky-600 dark:hover:bg-sky-950/50 transition-colors cursor-pointer"
                        title="Sửa thuốc này"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmTarget({ type: 'med', med: rx })}
                        disabled={Boolean(busyId)}
                        className="rounded-lg p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/50 transition-colors cursor-pointer"
                        title="Xóa thuốc này"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </>
                  )}
                </div>
              </div>

              <p className="text-[11.5px] font-semibold text-sky-600 dark:text-sky-400">
                Liều: {rx.dosage} • {sessionCount} buổi/ngày • {rx.frequency || 'Hàng ngày'}
              </p>

              {rx.instructions && (
                <p className="text-[11.5px] text-slate-500 dark:text-slate-400">Cách dùng: {rx.instructions}</p>
              )}

              {rx.schedule_times && rx.schedule_times.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 pt-1">
                  {rx.schedule_times.map((t) => (
                    <span
                      key={t}
                      className="inline-flex items-center gap-1 rounded-lg bg-indigo-50 px-2 py-0.5 text-[10.5px] font-semibold text-indigo-600 dark:bg-indigo-950/40 dark:text-indigo-300"
                    >
                      <Clock className="h-3 w-3" />
                      {formatSessionTimeLabel(t)}
                    </span>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {patientId &&
        (isAddingMed ? (
          <div className="rounded-xl border border-emerald-200 dark:border-emerald-800 bg-white dark:bg-[#0F172A] p-3.5 space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-emerald-700 dark:text-emerald-300">Thêm thuốc vào đơn</span>
              <button
                type="button"
                onClick={() => setIsAddingMed(false)}
                className="text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <input
                type="text"
                value={newMed.medication_name}
                onChange={(e) => setNewMed({ ...newMed, medication_name: e.target.value })}
                placeholder="Tên thuốc (*)"
                className={INPUT_CLS}
              />
              <input
                type="text"
                value={newMed.quantity}
                onChange={(e) => setNewMed({ ...newMed, quantity: e.target.value })}
                placeholder="Tổng số lượng (VD: 30 viên)"
                className={INPUT_CLS}
              />
              <input
                type="text"
                value={newMed.dosage}
                onChange={(e) => setNewMed({ ...newMed, dosage: e.target.value })}
                placeholder="Liều dùng (VD: 1 viên/lần)"
                className={INPUT_CLS}
              />
              <input
                type="text"
                value={newMed.instructions}
                onChange={(e) => setNewMed({ ...newMed, instructions: e.target.value })}
                placeholder="Cách dùng"
                className={INPUT_CLS}
              />
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {PRESET_TIMES.map(({ time, label }) => {
                const active = newMed.schedule_times.includes(time);
                return (
                  <button
                    key={time}
                    type="button"
                    onClick={() =>
                      toggleTimeIn(newMed.schedule_times, (v) => setNewMed({ ...newMed, schedule_times: v }), time)
                    }
                    className={`rounded-lg px-2 py-1 text-[11px] font-semibold border cursor-pointer ${
                      active
                        ? 'bg-blue-600 text-white border-blue-600'
                        : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                    }`}
                  >
                    {label}
                  </button>
                );
              })}
              <input
                type="text"
                value={newCustomTime}
                onChange={(e) => setNewCustomTime(e.target.value)}
                placeholder="HH:mm"
                className={`${INPUT_CLS} max-w-[90px]`}
              />
              <button
                type="button"
                onClick={() =>
                  addCustomTimeTo(
                    newCustomTime,
                    newMed.schedule_times,
                    (v) => setNewMed({ ...newMed, schedule_times: v }),
                    () => setNewCustomTime('')
                  )
                }
                className="rounded-xl bg-slate-100 dark:bg-slate-800 px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 dark:text-slate-200 cursor-pointer"
              >
                + Giờ
              </button>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setIsAddingMed(false)}
                className="rounded-xl border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-semibold text-slate-600 dark:text-slate-300 cursor-pointer"
              >
                Hủy
              </button>
              <button
                type="button"
                onClick={handleAddMedToOrder}
                disabled={busyId === 'add-med'}
                className="inline-flex items-center gap-1 rounded-xl bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 cursor-pointer disabled:opacity-60"
              >
                <Check className="h-3.5 w-3.5" />
                <span>{busyId === 'add-med' ? 'Đang thêm...' : 'Thêm thuốc'}</span>
              </button>
            </div>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => {
              setNewMed(createEmptyMed());
              setIsAddingMed(true);
              setIsEditingMeta(false);
              setEditingMedId(null);
            }}
            className="w-full flex items-center justify-center gap-1.5 rounded-xl border border-dashed border-sky-300 dark:border-sky-800 bg-sky-50/60 dark:bg-sky-950/20 py-2 text-xs font-bold text-sky-700 dark:text-sky-300 hover:bg-sky-100/70 transition-colors cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>Thêm thuốc vào đơn này</span>
          </button>
        ))}

      {dailySchedule.length > 0 && (
        <div className="rounded-xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-3">
          <h5 className="text-[11.5px] font-bold text-slate-900 dark:text-white mb-1.5">Lịch nhắc</h5>
          <div className="space-y-1">
            {dailySchedule.map((slot) => (
              <div key={slot.time} className="flex items-start gap-2.5 text-[11.5px]">
                <span className="font-bold text-orange-600 dark:text-orange-400 w-10 shrink-0">{slot.time}</span>
                <span className="text-slate-600 dark:text-slate-300">{slot.summary}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {isEditingMeta && (
        <div className="flex justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={() => setIsEditingMeta(false)}
            className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3.5 py-2 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-50 cursor-pointer"
          >
            Hủy
          </button>
          <button
            type="button"
            onClick={handleSaveMeta}
            disabled={busyId === 'save-meta'}
            className="inline-flex items-center gap-1 rounded-xl bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700 cursor-pointer disabled:opacity-60"
          >
            <Check className="h-3.5 w-3.5" />
            <span>{busyId === 'save-meta' ? 'Đang lưu...' : 'Lưu đơn'}</span>
          </button>
        </div>
      )}

      {confirmTarget &&
        createPortal(
          <div className="fixed inset-0 z-[130] flex items-center justify-center bg-slate-900/55 p-4 backdrop-blur-xs animate-in fade-in duration-150">
            <div className="w-full max-w-sm rounded-2xl bg-white dark:bg-[#131C31] border border-slate-200 dark:border-slate-800 p-5 shadow-2xl text-center space-y-3">
              <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-full bg-rose-100 text-rose-600 dark:bg-rose-950/50 dark:text-rose-400">
                <Trash2 className="h-5 w-5" />
              </div>
              <h4 className="text-base font-extrabold text-slate-900 dark:text-white">
                {confirmTarget.type === 'group' ? 'Xóa đơn thuốc' : 'Xóa thuốc khỏi đơn'}
              </h4>
              <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-300">
                {confirmTarget.type === 'group' ? (
                  <>
                    Bác sĩ có chắc chắn muốn xóa đơn{' '}
                    <span className="font-bold text-slate-900 dark:text-white">"{group.title}"</span> (
                    {group.items.length} thuốc)?
                  </>
                ) : (
                  <>
                    Xóa thuốc{' '}
                    <span className="font-bold text-slate-900 dark:text-white">
                      "{confirmTarget.med.medication_name}"
                    </span>{' '}
                    khỏi đơn "{group.title}"?
                  </>
                )}
              </p>
              <p className="text-[11px] text-slate-400">Lịch nhắc loa Hub tương ứng cũng sẽ được ngừng đồng bộ.</p>
              <div className="flex gap-2.5 pt-2">
                <button
                  type="button"
                  onClick={() => setConfirmTarget(null)}
                  disabled={Boolean(busyId)}
                  className="flex-1 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 py-2 text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-100 cursor-pointer"
                >
                  Hủy
                </button>
                <button
                  type="button"
                  onClick={handleConfirmDelete}
                  disabled={Boolean(busyId)}
                  className="flex-1 rounded-xl bg-rose-600 py-2 text-xs font-bold text-white hover:bg-rose-700 cursor-pointer disabled:opacity-60"
                >
                  {busyId ? 'Đang xóa...' : 'Xóa'}
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}
    </div>
  );
};
