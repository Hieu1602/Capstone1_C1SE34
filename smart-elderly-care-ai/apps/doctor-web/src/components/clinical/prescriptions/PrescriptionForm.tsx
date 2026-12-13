/**
 * TỔNG QUAN FILE: PrescriptionForm.tsx (doctor-web/components/clinical/prescriptions)
 * - Vai trò: Biểu mẫu kê đơn thuốc mới cho bác sĩ trên Web (chẩn đoán, dặn dò, ngày bắt đầu/kết thúc, danh sách thuốc, giờ nhắc và tùy chọn phát loa Hub).
 * - Nơi sử dụng: Render bên trong `PrescriptionModal.tsx` trên cổng Web Bác sĩ.
 * - Luồng dữ liệu: Khởi tạo danh sách nháp `MedicationDraft` từ helper -> bác sĩ thêm/sửa từng dòng thuốc & khung giờ uống -> gửi API tạo đơn thuốc qua `doctorApi` và gọi `onSuccess`.
 */

import React, { useState } from 'react';
import { Plus, Trash2, X, Loader2, AlarmClock, Calendar } from 'lucide-react';
import { doctorApi } from '../../../services/api';
import { getTodayYMD } from '../../../utils/dateFilter';
import {
  MedicationDraft,
  PRESET_TIMES,
  DURATION_PILLS,
  QUANTITY_OPTIONS,
  DOSAGE_OPTIONS,
  FREQUENCY_OPTIONS,
  INPUT_CLS,
  createEmptyMed,
  addDays,
  parseCustomTime,
} from './prescriptionHelpers';

/**
 * Ô chọn kết hợp giữa danh sách giá trị cài sẵn và chế độ nhập tay tùy chỉnh (`Khác (tự nhập)...`).
 * @param props Gồm `value`, danh sách `options`, callback `onChange`, `placeholder` và cờ `required`.
 */
const ComboSelect: React.FC<{
  value: string;
  options: readonly string[];
  onChange: (val: string) => void;
  placeholder: string;
  required?: boolean;
}> = ({ value, options, onChange, placeholder, required }) => {
  const isPreset = options.includes(value);
  const [customMode, setCustomMode] = useState(() => Boolean(value && !isPreset));
  const selectVal = customMode || (value && !isPreset) ? '__custom__' : value;

  return (
    <div className="space-y-1.5">
      <select
        required={required && !customMode}
        value={selectVal}
        onChange={(e) => {
          if (e.target.value === '__custom__') {
            setCustomMode(true);
            if (isPreset) onChange('');
          } else {
            setCustomMode(false);
            onChange(e.target.value);
          }
        }}
        className={INPUT_CLS}
      >
        {options.map((opt) => (
          <option key={opt} value={opt}>
            {opt}
          </option>
        ))}
        <option value="__custom__">Khác (tự nhập)...</option>
      </select>
      {(customMode || (value && !isPreset)) && (
        <input
          type="text"
          required={required}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          className={INPUT_CLS}
        />
      )}
    </div>
  );
};

/** Props đầu vào cho biểu mẫu kê đơn thuốc mới trên Web Bác sĩ. */
interface PrescriptionFormProps {
  /** ID bệnh nhân được kê đơn thuốc. */
  patientId: string;
  /** Callback hủy bỏ và đóng biểu mẫu. */
  onCancel: () => void;
  /** Callback thông báo ra ngoài khi lưu đơn thuốc thành công. */
  onSuccess: () => void;
  /** Callback truyền hoặc xóa thông báo lỗi hiển thị trên modal cha. */
  onError: (msg: string | null) => void;
}

/**
 * Biểu mẫu kê đơn thuốc đa thuốc với chọn nhanh thời lượng điều trị, giờ nhắc uống thuốc và phát loa tiếng Việt.
 */
export const PrescriptionForm: React.FC<PrescriptionFormProps> = ({
  patientId,
  onCancel,
  onSuccess,
  onError,
}) => {
  const [saving, setSaving] = useState(false);
  const [diagnosis, setDiagnosis] = useState('Đơn thuốc điều trị');
  const [generalNotes, setGeneralNotes] = useState('');
  const [startDate, setStartDate] = useState(() => getTodayYMD());
  const [endDate, setEndDate] = useState(() => addDays(getTodayYMD(), 7));
  const [medications, setMedications] = useState<MedicationDraft[]>(() => [createEmptyMed()]);
  const [enableSpeaker, setEnableSpeaker] = useState(true);
  const [customTimeTargetId, setCustomTimeTargetId] = useState<string | null>(null);
  const [customTimeInput, setCustomTimeInput] = useState('');

  /** Tính nhanh ngày kết thúc đơn thuốc bằng cách cộng `days` ngày vào ngày bắt đầu điều trị. */
  const handleSetDuration = (days: number) => {
    const base = startDate || getTodayYMD();
    setEndDate(addDays(base, days));
  };

  // Cập nhật từng phần thuộc tính của một thuốc trong danh sách nháp theo ID mà không ảnh hưởng thuốc khác.
  const updateMed = (id: string, patch: Partial<MedicationDraft>) => {
    setMedications((prev) => prev.map((m) => (m.id === id ? { ...m, ...patch } : m)));
  };

  // Bật hoặc tắt một khung giờ uống thuốc trong bản nháp và giữ danh sách giờ luôn sắp xếp tăng dần.
  const toggleMedTime = (id: string, time: string) => {
    setMedications((prev) =>
      prev.map((m) => {
        if (m.id !== id) return m;
        const exists = m.schedule_times.includes(time);
        const nextTimes = exists
          ? m.schedule_times.filter((t) => t !== time)
          : [...m.schedule_times, time].sort();
        return { ...m, schedule_times: nextTimes };
      })
    );
  };

  // Kiểm tra định dạng giờ uống thuốc tùy chỉnh rồi báo lỗi hoặc thêm vào lịch uống thuốc của mục tương ứng.
  const handleAddCustomTime = (id: string) => {
    const parsed = parseCustomTime(customTimeInput);
    if (parsed.error) {
      onError(parsed.error);
      return;
    }
    const formatted = parsed.formatted!;
    setMedications((prev) =>
      prev.map((item) =>
        item.id === id && !item.schedule_times.includes(formatted)
          ? { ...item, schedule_times: [...item.schedule_times, formatted].sort() }
          : item
      )
    );
    onError(null);
    setCustomTimeInput('');
    setCustomTimeTargetId(null);
  };

  // Xác thực khoảng ngày điều trị và thông tin bắt buộc của từng thuốc trước khi gửi API tạo đơn hàng loạt.
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (startDate && endDate && endDate < startDate) {
      onError('Ngày kết thúc đợt thuốc phải lớn hơn hoặc bằng ngày bắt đầu.');
      return;
    }

    const invalid = medications.find(
      (m) => !m.medication_name.trim() || !m.quantity.trim() || !m.dosage.trim()
    );
    if (invalid) {
      onError('Vui lòng nhập đầy đủ Tên thuốc, Số lượng và Liều dùng cho tất cả thuốc.');
      return;
    }

    setSaving(true);
    onError(null);
    // Gửi yêu cầu tạo đơn thuốc hàng loạt, reset form khi thành công và bắt lỗi API để hiển thị chi tiết.
    try {
      await doctorApi.createBatchPrescriptions(patientId, {
        diagnosis: diagnosis.trim() || 'Đơn thuốc điều trị',
        general_notes: generalNotes.trim() || undefined,
        enable_speaker_reminder: enableSpeaker,
        start_date: startDate || undefined,
        end_date: endDate || undefined,
        medications: medications.map((m) => ({
          medication_name: m.medication_name.trim(),
          quantity: m.quantity.trim(),
          dosage: m.dosage.trim(),
          frequency: m.frequency.trim() || 'Hàng ngày',
          schedule_times: m.schedule_times.length > 0 ? m.schedule_times : ['08:00'],
          instructions: m.instructions.trim() || 'Theo chỉ định của Bác sĩ',
        })),
      });

      const freshToday = getTodayYMD();
      setDiagnosis('Đơn thuốc điều trị');
      setGeneralNotes('');
      setStartDate(freshToday);
      setEndDate(addDays(freshToday, 7));
      setMedications([createEmptyMed()]);
      onSuccess();
    } catch (err: any) {
      onError(err.response?.data?.detail || 'Không thể lưu đơn thuốc. Vui lòng thử lại.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <form
      onSubmit={handleSubmit}
      className="rounded-2xl border border-blue-200/90 bg-slate-50/70 dark:border-blue-900/60 dark:bg-[#0F172A]/80 p-5 space-y-4 animate-in fade-in duration-150"
    >
      <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-2.5">
        <h5 className="text-sm font-bold text-slate-900 dark:text-white">Kê Đơn Thuốc Mới</h5>
        <button
          type="button"
          onClick={onCancel}
          className="text-xs font-semibold text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
        >
          Hủy
        </button>
      </div>

      {/* Chẩn đoán & Lời dặn dò chung */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
            Chẩn đoán / Tên đợt khám
          </label>
          <input
            type="text"
            value={diagnosis}
            onChange={(e) => setDiagnosis(e.target.value)}
            placeholder="Đơn thuốc điều trị"
            className={INPUT_CLS}
          />
        </div>
        <div>
          <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
            Lời dặn dò chung của Bác sĩ
          </label>
          <input
            type="text"
            value={generalNotes}
            onChange={(e) => setGeneralNotes(e.target.value)}
            placeholder="VD: Ăn nhạt, uống nhiều nước, tập thể dục nhẹ..."
            className={INPUT_CLS}
          />
        </div>
      </div>

      {/* Thời gian đợt điều trị (Ngày bắt đầu & Ngày kết thúc) */}
      <div className="rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-[#131C31] p-4 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-xs font-bold text-slate-800 dark:text-slate-200">
            <Calendar className="h-4 w-4 text-blue-600 dark:text-blue-400" />
            <span>Thời gian đợt dùng thuốc</span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="text-[11px] text-slate-400 mr-1 hidden sm:inline">Thời hạn nhanh:</span>
            {DURATION_PILLS.map((pill) => (
              <button
                key={pill.days}
                type="button"
                onClick={() => handleSetDuration(pill.days)}
                className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-semibold text-slate-700 hover:border-blue-300 hover:bg-blue-50 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:border-blue-700 dark:hover:bg-blue-950/40 dark:hover:text-blue-300 transition-colors cursor-pointer"
              >
                {pill.label}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
              Ngày bắt đầu (*)
            </label>
            <input
              type="date"
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
              className={INPUT_CLS}
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
              Ngày kết thúc (*)
            </label>
            <input
              type="date"
              value={endDate}
              onChange={(e) => setEndDate(e.target.value)}
              className={INPUT_CLS}
            />
          </div>
        </div>
      </div>

      {/* Danh mục thuốc kê đơn */}
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <span className="text-xs font-bold text-slate-800 dark:text-slate-200">
            Danh mục thuốc kê đơn ({medications.length})
          </span>
        </div>

        {medications.map((med, idx) => (
          <div
            key={med.id}
            className="rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-[#131C31] p-4 space-y-3 shadow-2xs"
          >
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center rounded-lg bg-sky-50 px-2.5 py-0.5 text-[11px] font-bold text-sky-700 dark:bg-sky-950/60 dark:text-sky-300">
                Thuốc #{idx + 1}
              </span>
              {medications.length > 1 && (
                <button
                  type="button"
                  onClick={() => setMedications((prev) => prev.filter((item) => item.id !== med.id))}
                  className="inline-flex items-center gap-1 text-[11px] font-semibold text-rose-500 hover:text-rose-600 cursor-pointer"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>Xóa thuốc</span>
                </button>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Tên thuốc (*)
                </label>
                <input
                  type="text"
                  required
                  value={med.medication_name}
                  onChange={(e) => updateMed(med.id, { medication_name: e.target.value })}
                  placeholder="VD: Amlodipine 5mg"
                  className={INPUT_CLS}
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Số lượng (*)
                </label>
                <ComboSelect
                  required
                  value={med.quantity}
                  options={QUANTITY_OPTIONS}
                  onChange={(val) => updateMed(med.id, { quantity: val })}
                  placeholder="VD: 30 viên"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Liều dùng (*)
                </label>
                <ComboSelect
                  required
                  value={med.dosage}
                  options={DOSAGE_OPTIONS}
                  onChange={(val) => updateMed(med.id, { dosage: val })}
                  placeholder="VD: 1 viên/lần"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Tần suất
                </label>
                <ComboSelect
                  value={med.frequency}
                  options={FREQUENCY_OPTIONS}
                  onChange={(val) => updateMed(med.id, { frequency: val })}
                  placeholder="VD: Hàng ngày"
                />
              </div>
            </div>

            {/* Giờ uống thuốc bằng nút chọn nhanh giống Mobile */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Giờ uống thuốc
                </label>
                <span className="text-[11px] font-bold text-sky-600 dark:text-sky-400">
                  Đã chọn {med.schedule_times.length} cữ
                </span>
              </div>

              <div className="flex flex-wrap gap-2">
                {PRESET_TIMES.map(({ time, label, Icon }) => {
                  const active = med.schedule_times.includes(time);
                  return (
                    <button
                      key={time}
                      type="button"
                      onClick={() => toggleMedTime(med.id, time)}
                      className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold transition-all cursor-pointer ${
                        active
                          ? 'border-sky-600 bg-sky-600 text-white shadow-xs'
                          : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300'
                      }`}
                    >
                      <Icon className="h-3.5 w-3.5" />
                      <span>{label}</span>
                    </button>
                  );
                })}

                <button
                  type="button"
                  onClick={() => {
                    setCustomTimeTargetId(customTimeTargetId === med.id ? null : med.id);
                    setCustomTimeInput('09:00');
                  }}
                  className="inline-flex items-center gap-1 rounded-xl border border-dashed border-sky-400 bg-sky-50/50 px-3 py-1.5 text-xs font-bold text-sky-600 hover:bg-sky-50 dark:bg-sky-950/30 dark:text-sky-400 cursor-pointer"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>Giờ khác</span>
                </button>
              </div>

              {customTimeTargetId === med.id && (
                <div className="flex flex-wrap items-center gap-2 rounded-xl border border-sky-200/80 bg-sky-50/40 p-2 dark:border-sky-900/60 dark:bg-sky-950/20">
                  <input
                    type="time"
                    value={customTimeInput}
                    onChange={(e) => setCustomTimeInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleAddCustomTime(med.id);
                      }
                    }}
                    className="h-8 rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-semibold text-slate-800 focus:border-sky-500 focus:outline-hidden dark:border-slate-700 dark:bg-[#0F172A] dark:text-white"
                  />
                  <button
                    type="button"
                    onClick={() => handleAddCustomTime(med.id)}
                    className="h-8 rounded-lg bg-sky-600 px-3 text-xs font-bold text-white hover:bg-sky-700 cursor-pointer"
                  >
                    Thêm giờ
                  </button>
                  <button
                    type="button"
                    onClick={() => setCustomTimeTargetId(null)}
                    className="h-8 rounded-lg px-2.5 text-xs font-semibold text-slate-500 hover:bg-slate-200/60 dark:text-slate-400 dark:hover:bg-slate-800 cursor-pointer"
                  >
                    Hủy
                  </button>
                </div>
              )}

              {med.schedule_times.length > 0 && (
                <div className="flex flex-wrap gap-1.5 pt-0.5">
                  {med.schedule_times.map((t) => (
                    <span
                      key={t}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-sky-300 bg-sky-50 px-2.5 py-1 text-xs font-bold text-sky-700 dark:border-sky-800 dark:bg-sky-950/50 dark:text-sky-300"
                    >
                      <AlarmClock className="h-3.5 w-3.5" />
                      <span>{t}</span>
                      <button
                        type="button"
                        onClick={() => toggleMedTime(med.id, t)}
                        className="rounded-full text-rose-500 hover:text-rose-600 cursor-pointer"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Dặn dò cách uống
              </label>
              <input
                type="text"
                value={med.instructions}
                onChange={(e) => updateMed(med.id, { instructions: e.target.value })}
                placeholder="VD: Uống sau ăn 15 phút"
                className={INPUT_CLS}
              />
            </div>
          </div>
        ))}

        <button
          type="button"
          onClick={() => setMedications((prev) => [...prev, createEmptyMed()])}
          className="w-full flex items-center justify-center gap-1.5 rounded-xl border border-sky-500 bg-white dark:bg-[#131C31] py-2.5 text-xs font-bold text-sky-600 hover:bg-sky-50 dark:text-sky-400 dark:hover:bg-sky-950/30 transition-colors cursor-pointer"
        >
          <Plus className="h-4 w-4" />
          <span>Thêm loại thuốc vào đơn</span>
        </button>
      </div>

      {/* Toggle Nhắc nhở qua Loa Hub AI */}
      <div className="flex items-center justify-between rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-[#131C31] px-4 py-3">
        <div>
          <p className="text-xs font-bold text-slate-900 dark:text-white">Nhắc nhở qua Loa Hub AI</p>
          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            Tự động phát lời nhắc uống thuốc cho bệnh nhân
          </p>
        </div>
        <button
          type="button"
          onClick={() => setEnableSpeaker((v) => !v)}
          className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ${
            enableSpeaker ? 'bg-blue-600' : 'bg-slate-300 dark:bg-slate-700'
          }`}
        >
          <span
            className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition duration-200 ${
              enableSpeaker ? 'translate-x-5' : 'translate-x-0'
            }`}
          />
        </button>
      </div>

      <div className="flex justify-end space-x-2 pt-2">
        <button
          type="button"
          onClick={onCancel}
          className="rounded-xl px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800 cursor-pointer"
        >
          Đóng
        </button>
        <button
          type="submit"
          disabled={saving}
          className="flex items-center space-x-1.5 rounded-xl bg-blue-600 px-5 py-2.5 text-xs font-bold text-white shadow-xs hover:bg-blue-700 disabled:opacity-50 cursor-pointer"
        >
          {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
          <span>Lưu Đơn Thuốc ({medications.length} loại)</span>
        </button>
      </div>
    </form>
  );
};
