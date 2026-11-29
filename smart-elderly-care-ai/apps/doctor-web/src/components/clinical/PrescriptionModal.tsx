// src/components/clinical/PrescriptionModal.tsx
// Modal Quản lý Đơn thuốc & Cấu hình Loa thông minh nhắc nhở (đồng bộ 100% với Mobile App)

import React, { useState } from 'react';
import { createPortal } from 'react-dom';
import { PrescriptionItem } from '../../types';
import { doctorApi } from '../../services/api';
import { Pill, Plus, Trash2, Volume2, X, Clock, AlertCircle, Calendar } from 'lucide-react';
import { useBodyScrollLock } from '../../hooks/useBodyScrollLock';
import { PrescriptionForm } from './PrescriptionForm';

interface PrescriptionModalProps {
  patientId: string;
  patientName: string;
  prescriptions: PrescriptionItem[];
  onClose: () => void;
  onRefresh: () => void;
}

export const PrescriptionModal: React.FC<PrescriptionModalProps> = ({
  patientId,
  patientName,
  prescriptions,
  onClose,
  onRefresh,
}) => {
  const [showAddForm, setShowAddForm] = useState(prescriptions.length === 0);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleDelete = async (rxId: string) => {
    if (!confirm('Bác sĩ có chắc muốn ngừng đơn thuốc này không?')) return;
    try {
      await doctorApi.deletePrescription(patientId, rxId);
      onRefresh();
    } catch {
      alert('Không thể xóa đơn thuốc.');
    }
  };

  const handleToggleReminder = async (rxId: string) => {
    try {
      await doctorApi.togglePrescriptionReminder(patientId, rxId);
      onRefresh();
    } catch {
      alert('Không thể đổi trạng thái nhắc loa.');
    }
  };

  useBodyScrollLock();

  return createPortal(
    <div className="fixed inset-0 top-0 left-0 right-0 bottom-0 w-screen h-screen z-[100] !mt-0 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-sm animate-in fade-in duration-150">
      <div className="relative z-[101] flex max-h-[90vh] w-full max-w-2xl flex-col rounded-3xl bg-white dark:bg-[#131C31] shadow-2xl border border-slate-100 dark:border-slate-800/80 overflow-hidden">
        <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800/80 px-6 py-4 bg-slate-50/50 dark:bg-[#131C31]">
          <div className="flex items-center space-x-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-blue-100 text-blue-600 dark:bg-blue-950/50 dark:text-blue-400">
              <Pill className="h-5 w-5" />
            </div>
            <div>
              <h3 className="text-base font-bold text-slate-900 dark:text-white">Phác đồ Đơn thuốc Điều trị</h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Bệnh nhân: <span className="font-semibold text-slate-700 dark:text-slate-200">{patientName}</span>
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="rounded-xl p-2 text-slate-400 hover:bg-slate-100 hover:text-slate-600 dark:hover:bg-slate-800 dark:hover:text-slate-200 transition-colors cursor-pointer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          {errorMsg && (
            <div className="flex items-center space-x-2 rounded-xl bg-rose-50 p-3 text-xs text-rose-700 border border-rose-200 dark:bg-rose-950/50 dark:border-rose-900 dark:text-rose-300">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          <div className="flex items-start space-x-3 rounded-2xl border border-blue-100 bg-blue-50/60 dark:border-blue-900/50 dark:bg-blue-950/30 p-4">
            <Volume2 className="h-5 w-5 text-blue-600 dark:text-blue-400 shrink-0 mt-0.5" />
            <div className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
              <strong className="text-blue-900 dark:text-blue-300">Tự động phát loa Hub tiếng Việt:</strong> Mọi thuốc được bật nhắc nhở sẽ tự động được đồng bộ xuống loa thông minh Orange Pi tại nhà bệnh nhân để đọc to tên thuốc và liều dùng vào đúng giờ hẹn.
            </div>
          </div>

          <div>
            <div className="flex items-center justify-between mb-3">
              <h4 className="text-xs font-bold uppercase tracking-wider text-slate-400">
                Thuốc đang sử dụng ({prescriptions.length})
              </h4>
              {!showAddForm && (
                <button
                  onClick={() => setShowAddForm(true)}
                  className="flex items-center space-x-1.5 rounded-xl bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white shadow-xs hover:bg-blue-700 transition-colors cursor-pointer"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>Kê thêm thuốc</span>
                </button>
              )}
            </div>

            {prescriptions.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-slate-200 dark:border-slate-700/80 p-8 text-center text-xs text-slate-400 bg-slate-50/50 dark:bg-[#0F172A]/50">
                Chưa có đơn thuốc nào được ghi nhận cho bệnh nhân này.
              </div>
            ) : (
              <div className="space-y-2.5">
                {prescriptions.map((rx) => (
                  <div
                    key={rx.id}
                    className="flex items-center justify-between rounded-2xl border border-slate-200/80 bg-white dark:bg-[#0F172A] dark:border-slate-800/80 p-3.5 shadow-xs transition-colors hover:border-blue-200 dark:hover:border-slate-700"
                  >
                    <div className="space-y-1">
                      <div className="flex items-center space-x-2">
                        <span className="font-bold text-slate-900 dark:text-white text-sm">{rx.medication_name}</span>
                        <span className="rounded-md bg-blue-50 px-2 py-0.5 text-[10px] font-semibold text-blue-700 dark:bg-blue-950/50 dark:text-blue-300">
                          {rx.dosage}
                        </span>
                      </div>
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        {rx.frequency} • {rx.instructions || 'Theo chỉ định của Bác sĩ'}
                      </p>
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-400">
                        <div className="flex items-center space-x-1">
                          <Clock className="h-3 w-3" />
                          <span>Giờ uống: {rx.schedule_times?.join(', ') || 'Chưa đặt'}</span>
                        </div>
                        {(rx.start_date || rx.end_date) && (
                          <div className="flex items-center space-x-1 text-blue-600 dark:text-blue-400 font-medium">
                            <Calendar className="h-3 w-3" />
                            <span>
                              Đợt dùng: {rx.start_date || '...'} → {rx.end_date || '...'}
                            </span>
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center space-x-3">
                      <button
                        onClick={() => handleToggleReminder(rx.id)}
                        className={`flex items-center space-x-1 rounded-xl px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer ${
                          rx.enable_speaker_reminder
                            ? 'bg-emerald-50 text-emerald-700 border border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800/60'
                            : 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400'
                        }`}
                        title="Bật/Tắt phát loa Hub"
                      >
                        <Volume2 className="h-3.5 w-3.5" />
                        <span>{rx.enable_speaker_reminder ? 'Nhắc loa: Bật' : 'Nhắc loa: Tắt'}</span>
                      </button>
                      <button
                        onClick={() => handleDelete(rx.id)}
                        className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/50 dark:hover:text-rose-400 transition-colors cursor-pointer"
                        title="Ngừng đơn thuốc này"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {showAddForm && (
            <PrescriptionForm
              patientId={patientId}
              onCancel={() => setShowAddForm(false)}
              onError={setErrorMsg}
              onSuccess={() => {
                setShowAddForm(false);
                onRefresh();
              }}
            />
          )}
        </div>

        <div className="border-t border-slate-100 dark:border-slate-800/80 px-6 py-3.5 bg-slate-50/50 dark:bg-[#131C31] flex justify-end">
          <button
            onClick={onClose}
            className="rounded-xl bg-slate-200 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-300 transition-colors cursor-pointer"
          >
            Đóng
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
};
