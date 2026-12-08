/**
 * TỔNG QUAN FILE: RegisterScreen.tsx (apps/mobile/src/features/auth/screens)
 * - Vai trò: Màn hình Đăng ký tài khoản 3 bước (`select_role` chọn Người thân/Bác sĩ -> `form` nhập thông tin & tra cứu CCHN -> `verify` xác minh OTP SMS).
 * - Ai gọi / Nơi sử dụng: Navigator xác thực trong `apps/mobile`.
 * - Luồng dữ liệu: Điều phối `RegisterRoleSelectStep`, `RegisterFormStep`, `RegisterVerifyOtpStep`; gọi `authApi` để gửi OTP, tra cứu CCHN bác sĩ và tạo tài khoản.
 */

import React, { useEffect, useState } from "react";
import {
    View,
    Text,
    TouchableOpacity,
    StyleSheet,
    KeyboardAvoidingView,
    Platform,
    ScrollView,
    SafeAreaView,
} from "react-native";
import { LocalizedAlert as Alert } from "../../../i18n/LocalizedComponents";
import { Ionicons } from "@expo/vector-icons";
import { authApi } from "../../../services/api";
import {
    RegisterRoleSelectStep,
    RegisterFormStep,
    RegisterVerifyOtpStep,
    CchnVerifiedInfo,
} from "../components/register";
import { validateFullName } from "../utils/nameValidation";
import { normalizePhone, validatePhoneNumber } from "../utils/phoneValidation";
import { useAuthStore } from "../../../store/useAuthStore";
import { useDeviceStore } from "../../../store/useDeviceStore";
import { useHealthStore } from "../../../store/useHealthStore";
import { usePatientStore } from "../../../store/usePatientStore";
import { useAlertStore } from "../../../store/useAlertStore";

/**
 * Màn hình Đăng ký tài khoản 3 bước:
 * 1) Chọn vai trò (`select_role`: Người thân / Bác sĩ gia đình),
 * 2) Nhập biểu mẫu thông tin & tra cứu CCHN (nếu là Bác sĩ),
 * 3) Xác minh OTP SMS và tạo tài khoản.
 */
export default function RegisterScreen({ route, navigation }: any) {
    // Trạng thái màn hình:
    // - 'select_role': Màn hình chọn vai trò trực quan (Người thân vs Bác sĩ)
    // - 'form': Màn hình form điền thông tin tương ứng của vai trò đã chọn
    // - 'verify': Màn hình xác thực OTP SMS
    const initialRole: "user" | "doctor" =
        route?.params?.role === "doctor" ? "doctor" : "user";
    const [step, setStep] = useState<"select_role" | "form" | "verify">(
        route?.params?.role ? "form" : "select_role",
    );
    const [accountType, setAccountType] = useState<"user" | "doctor">(
        initialRole,
    );

    // State biểu mẫu đăng ký chung
    const [fullName, setFullName] = useState("");
    const [phone, setPhone] = useState("");
    const [password, setPassword] = useState("");
    const [confirmPassword, setConfirmPassword] = useState("");
    const [errorMessage, setErrorMessage] = useState<string | null>(null);

    // State thông tin chuyên môn dành riêng cho Bác sĩ gia đình
    const [cchnNumber, setCchnNumber] = useState("");
    const [workplace, setWorkplace] = useState("");
    const [specialty, setSpecialty] = useState("");
    const [verifyingCchn, setVerifyingCchn] = useState(false);
    const [cchnVerifiedInfo, setCchnVerifiedInfo] =
        useState<CchnVerifiedInfo | null>(null);

    // Trạng thái ẩn/hiện mật khẩu
    const [showPassword, setShowPassword] = useState(false);
    const [showConfirmPassword, setShowConfirmPassword] = useState(false);

    // Trạng thái mã OTP, đang tải và bộ đếm gửi lại mã (60s)
    const [otp, setOtp] = useState("");
    const [loading, setLoading] = useState(false);
    const [resendSeconds, setResendSeconds] = useState(0);

    // Đếm ngược thời gian chờ gửi lại OTP mỗi giây (giữ nguyên một interval duy nhất trong suốt 60s)
    const isCountingDown = resendSeconds > 0;
    // Chạy bộ đếm ngược mỗi giây khi đang chờ gửi lại OTP và dọn interval khi hết giờ hoặc unmount
    useEffect(() => {
        if (!isCountingDown) return undefined;
        const timer = setInterval(() => {
            setResendSeconds((prev) => (prev <= 1 ? 0 : prev - 1));
        }, 1000);
        return () => clearInterval(timer);
    }, [isCountingDown]);

    /** Bắt đầu đếm ngược 60 giây cho nút gửi lại mã OTP. */
    const startResendCountdown = () => setResendSeconds(60);

    /** Chọn vai trò tài khoản ở bước 1 và chuyển sang bước nhập biểu mẫu. */
    const handleChooseRole = (role: "user" | "doctor") => {
        setAccountType(role);
        setStep("form");
    };

    /** Gọi API tra cứu & xác minh Chứng chỉ hành nghề (CCHN) và tự điền nơi công tác/chuyên khoa nếu có. */
    const handleCheckCchn = async () => {
        const cleanCchn = cchnNumber.trim();
        const cleanName = fullName.trim();

        // Chặn kiểm tra chứng chỉ hành nghề nếu chưa nhập họ tên bác sĩ để phục vụ đối soát dữ liệu
        if (!cleanName) {
            Alert.alert(
                "Chưa nhập họ tên",
                "Vui lòng nhập Họ và tên Bác sĩ trước để đối soát với thông tin CCHN.",
            );
            return;
        }
        // Chặn gọi API tra cứu khi người dùng chưa nhập mã số Chứng chỉ hành nghề y tế
        if (!cleanCchn) {
            Alert.alert(
                "Chưa nhập CCHN",
                "Vui lòng nhập Số Chứng chỉ hành nghề y tế (VD: 001234/HCM-CCHN).",
            );
            return;
        }

        setVerifyingCchn(true);
        setCchnVerifiedInfo(null);
        // Gọi API xác minh CCHN theo họ tên, tự điền chuyên khoa và nơi công tác nếu trường còn trống
        try {
            const response = await authApi.verifyCchn(cleanCchn, cleanName);
            const data = response.data;
            setCchnVerifiedInfo(data);

            if (data.scope_of_practice && !specialty) {
                setSpecialty(data.scope_of_practice);
            }
            if (data.workplace && !workplace) {
                setWorkplace(data.workplace);
            }

            Alert.alert(
                "Xác minh thành công",
                `Bác sĩ: ${data.official_name || cleanName}\nPhạm vi: ${data.scope_of_practice || "Khám chữa bệnh"}\nTrạng thái: ${data.status || "Đang hoạt động"}`,
            );
        } catch (error: any) {
            const errorMsg =
                error.response?.data?.detail ||
                "Không thể xác minh CCHN trên Cổng Sở Y tế.";
            setCchnVerifiedInfo({ valid: false, message: errorMsg });
            Alert.alert("Xác minh thất bại", errorMsg);
        } finally {
            setVerifyingCchn(false);
        }
    };

    /** Kiểm tra nhanh SĐT đã tồn tại trong hệ thống hay chưa ngay khi người dùng rời khỏi ô nhập SĐT. */
    const handleBlurPhone = async () => {
        const formatted = normalizePhone(phone);
        if (!formatted || formatted.length < 9) return;
        // Kiểm tra nhanh SĐT đã tồn tại khi rời ô nhập để báo lỗi sớm trước lúc bấm đăng ký
        try {
            const checkRes = await authApi.checkPhone(formatted);
            if (checkRes.data?.exists) {
                const errorMsg =
                    checkRes.data?.message ||
                    "Số điện thoại này đã được đăng ký tài khoản. Vui lòng đăng nhập hoặc dùng số khác.";
                setErrorMessage(errorMsg);
            }
        } catch (_) {}
    };

    /** Bước 2 -> Bước 3: Kiểm tra hợp lệ toàn bộ biểu mẫu, kiểm tra trùng SĐT và gửi mã OTP SMS. */
    const handleRegister = async () => {
        setErrorMessage(null);
        const formattedPhone = normalizePhone(phone);

        if (
            !fullName.trim() ||
            !formattedPhone ||
            !password ||
            !confirmPassword
        ) {
            const msg = "Vui lòng điền đầy đủ họ tên, số điện thoại và mật khẩu.";
            setErrorMessage(msg);
            Alert.alert("Thiếu thông tin", msg);
            return;
        }

        const nameValidation = validateFullName(fullName);
        // Chặn tiếp tục và cảnh báo nếu họ tên nhập vào không vượt qua bước kiểm tra tính hợp lệ
        if (!nameValidation.isValid) {
            const msg = nameValidation.message || "Họ và tên không hợp lệ.";
            setErrorMessage(msg);
            Alert.alert("Họ và tên không hợp lệ", msg);
            return;
        }

        // Bắt buộc tài khoản bác sĩ phải nhập số Chứng chỉ hành nghề y khoa trước khi gửi mã OTP
        if (accountType === "doctor" && !cchnNumber.trim()) {
            const msg = "Vui lòng nhập Số Chứng chỉ hành nghề y khoa của Bác sĩ.";
            setErrorMessage(msg);
            Alert.alert("Thiếu CCHN", msg);
            return;
        }

        const phoneValidation = validatePhoneNumber(formattedPhone);
        // Chặn gửi OTP và hiển thị cảnh báo khi số điện thoại đăng ký không đúng định dạng hợp lệ
        if (!phoneValidation.isValid) {
            const msg = phoneValidation.message || "Số điện thoại không hợp lệ. Vui lòng kiểm tra lại.";
            setErrorMessage(msg);
            Alert.alert("Lỗi", msg);
            return;
        }

        // Chặn đăng ký và cảnh báo độ dài mật khẩu bắt buộc phải nằm trong khoảng 8 đến 16 ký tự
        if (password.length < 8 || password.length > 16) {
            const msg = "Mật khẩu chưa đủ mạnh: Độ dài phải từ 8 đến 16 ký tự.";
            setErrorMessage(msg);
            Alert.alert("Mật khẩu chưa đủ mạnh", msg);
            return;
        }

        if (
            !/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9]).{8,16}$/.test(
                password,
            )
        ) {
            const msg =
                "Mật khẩu chưa đủ mạnh: Cần có cả chữ hoa, chữ thường, số và ký hiệu đặc biệt (ví dụ: Care@123).";
            setErrorMessage(msg);
            Alert.alert("Mật khẩu chưa đủ mạnh", msg);
            return;
        }

        // Chặn gửi đăng ký khi mật khẩu và ô nhập lại mật khẩu xác nhận không trùng khớp nhau
        if (password !== confirmPassword) {
            const msg = "Mật khẩu và xác nhận lại mật khẩu không trùng khớp.";
            setErrorMessage(msg);
            Alert.alert("Mật khẩu không khớp", msg);
            return;
        }

        setLoading(true);
        // Kiểm tra trùng SĐT, xác minh bổ sung CCHN nếu là bác sĩ rồi gửi OTP để sang bước xác thực
        try {
            // 1. Kiểm tra nhanh số điện thoại đã tồn tại trong hệ thống chưa TRƯỚC KHI gửi OTP
            try {
                const checkRes = await authApi.checkPhone(formattedPhone);
                if (checkRes.data?.exists) {
                    const errorMsg =
                        checkRes.data?.message ||
                        "Số điện thoại này đã được đăng ký tài khoản. Vui lòng đăng nhập hoặc dùng số khác.";
                    setErrorMessage(errorMsg);
                    Alert.alert(
                        "Số điện thoại đã tồn tại",
                        errorMsg,
                        [
                            {
                                text: "Đăng nhập ngay",
                                onPress: () =>
                                    navigation.navigate("Login", {
                                        registeredPhone: phone.trim(),
                                    }),
                            },
                            {
                                text: "Đổi số khác",
                                style: "cancel",
                            },
                        ],
                    );
                    setLoading(false);
                    return;
                }
            } catch (_) {}

            if (accountType === "doctor" && !cchnVerifiedInfo?.valid) {
                // Thử xác minh ngầm CCHN lần nữa trước khi gửi OTP, bỏ qua lỗi mạng để không chặn luồng chính
                try {
                    const verifyRes = await authApi.verifyCchn(
                        cchnNumber.trim(),
                        fullName.trim(),
                    );
                    setCchnVerifiedInfo(verifyRes.data);
                } catch (_) {}
            }

            await authApi.requestOtp(formattedPhone);
            setStep("verify");
            startResendCountdown();
            Alert.alert(
                "Đã gửi mã OTP",
                `Mã xác minh đã được gửi tới số điện thoại ${formattedPhone}.`,
            );
        } catch (error: any) {
            const status = error?.response?.status;
            let errorMsg =
                error.response?.data?.detail ||
                "Không thể gửi mã xác minh. Vui lòng thử lại.";

            // Bắt lỗi HTTP 409 khi SĐT đã tồn tại và gợi ý chuyển ngay sang màn hình Đăng nhập
            if (status === 409) {
                errorMsg =
                    error?.response?.data?.detail ||
                    "Số điện thoại này đã được đăng ký tài khoản. Vui lòng đăng nhập hoặc dùng số khác.";
                setErrorMessage(errorMsg);
                Alert.alert(
                    "Số điện thoại đã tồn tại",
                    errorMsg,
                    [
                        {
                            text: "Đăng nhập ngay",
                            onPress: () =>
                                navigation.navigate("Login", {
                                    registeredPhone: phone.trim(),
                                }),
                        },
                        {
                            text: "Đổi số khác",
                            style: "cancel",
                        },
                    ],
                );
                return;
            }

            setErrorMessage(errorMsg);
            Alert.alert("Không thể tiếp tục", errorMsg);
        } finally {
            setLoading(false);
        }
    };

    /** Gửi lại mã OTP SMS khi bộ đếm 60 giây đã về 0. */
    const resendOtp = async () => {
        if (resendSeconds > 0) return;

        const formattedPhone = normalizePhone(phone);
        // Chặn gửi lại OTP nếu số điện thoại sau chuẩn hóa bị rỗng và cảnh báo người dùng nhập lại
        if (!formattedPhone) {
            Alert.alert("Thiếu thông tin", "Vui lòng nhập số điện thoại trước.");
            return;
        }

        setLoading(true);
        // Gửi lại mã OTP đăng ký qua API, kích hoạt đếm ngược 60 giây và báo lỗi nếu kết nối SMS hỏng
        try {
            await authApi.requestOtp(formattedPhone);
            startResendCountdown();
            Alert.alert(
                "Đã gửi lại mã",
                "Mã xác minh mới đã được gửi. Vui lòng kiểm tra tin nhắn.",
            );
        } catch (error: any) {
            Alert.alert(
                "Không gửi được mã",
                error.response?.data?.detail ||
                    "Không thể kết nối đến máy chủ SMS.",
            );
        } finally {
            setLoading(false);
        }
    };

    /** Bước 3: Xác thực mã OTP 6 chữ số và tạo tài khoản Bác sĩ hoặc Thành viên trên backend. */
    const completeRegistration = async () => {
        setErrorMessage(null);
        const formattedPhone = normalizePhone(phone);

        // Chặn hoàn tất đăng ký khi mã OTP nhập vào chưa đủ đúng 6 chữ số quy định
        if (otp.length !== 6) {
            const msg = "Vui lòng nhập đủ 6 chữ số mã xác thực OTP.";
            setErrorMessage(msg);
            Alert.alert(
                "Mã không hợp lệ",
                msg,
            );
            return;
        }

        setLoading(true);
        // Xác thực OTP rồi gọi API tạo tài khoản bác sĩ hoặc thành viên tương ứng với vai trò đã chọn
        try {
            await authApi.verifyOtp(formattedPhone, otp);

            if (accountType === "doctor") {
                await authApi.registerDoctor({
                    phone: formattedPhone,
                    full_name: fullName.trim(),
                    password,
                    role: "doctor",
                    otp_code: otp,
                    cchn_number: cchnNumber.trim(),
                    workplace: workplace.trim() || undefined,
                    specialty: specialty.trim() || undefined,
                });

                const successMsg =
                    "Tài khoản Bác sĩ gia đình đã được khởi tạo thành công! Vui lòng đăng nhập để bắt đầu kết nối bệnh nhân.";

                Alert.alert(
                    "Đăng ký Bác sĩ thành công!",
                    successMsg,
                    [
                        {
                            text: "Đăng nhập ngay",
                            onPress: () => {
                                navigation.replace("Login", {
                                    registeredPhone: phone.trim(),
                                    successMessage:
                                        "Đăng ký Bác sĩ thành công! Vui lòng nhập mật khẩu để đăng nhập.",
                                });
                            },
                        },
                    ],
                    { cancelable: false },
                );
            } else {
                await authApi.register({
                    phone: formattedPhone,
                    full_name: fullName.trim() || "Thành viên",
                    password,
                    role: "member",
                    otp_code: otp,
                });

                // Đăng xuất và reset toàn bộ store cục bộ sau khi đăng ký thành viên mới, tránh dính dữ liệu phiên cũ
                try {
                    useAuthStore.getState().logout();
                    useDeviceStore.getState().resetDeviceStore?.();
                    usePatientStore.getState().resetPatientStore?.();
                    useHealthStore.getState().resetHealthStore?.();
                    useAlertStore.getState().resetAlertStore?.();
                } catch {}

                const successMsg =
                    "Tài khoản của bạn đã được khởi tạo thành công! Vui lòng đăng nhập để bắt đầu sử dụng.";

                Alert.alert(
                    "Đăng ký tài khoản thành công!",
                    successMsg,
                    [
                        {
                            text: "Đăng nhập ngay",
                            onPress: () => {
                                navigation.replace("Login", {
                                    registeredPhone: phone.trim(),
                                    successMessage:
                                        "Đăng ký tài khoản thành công! Vui lòng nhập mật khẩu để đăng nhập.",
                                });
                            },
                        },
                    ],
                    { cancelable: false },
                );
            }
        } catch (error: any) {
            console.error("[Register] Error:", error);
            const status = error?.response?.status;
            const isNetworkErr =
                error?.message?.includes("Network Error") ||
                error?.code === "ERR_NETWORK" ||
                !error?.response;

            let errorMsg = "Không thể tạo tài khoản. Vui lòng kiểm tra lại thông tin.";

            // Phân loại lỗi mất kết nối, trùng SĐT (409), OTP sai (400) hoặc dữ liệu sai (422) để báo rõ nguyên nhân
            if (isNetworkErr) {
                errorMsg = "Không thể kết nối đến máy chủ. Vui lòng kiểm tra kết nối mạng và thử lại.";
            } else if (status === 409) {
                errorMsg =
                    error?.response?.data?.detail ||
                    "Số điện thoại này đã được đăng ký tài khoản. Vui lòng đăng nhập hoặc dùng số khác.";
            } else if (status === 400) {
                errorMsg =
                    error?.response?.data?.detail ||
                    "Mã xác minh không chính xác hoặc đã hết hạn.";
            } else if (status === 422) {
                errorMsg =
                    "Thông tin đăng ký không hợp lệ. Vui lòng kiểm tra lại họ tên, mật khẩu hoặc CCHN.";
            } else if (error?.response?.data?.detail) {
                const detail = error.response.data.detail;
                if (typeof detail === "string") {
                    errorMsg = detail;
                } else if (Array.isArray(detail) && detail[0]?.msg) {
                    errorMsg = detail[0].msg;
                }
            }

            setErrorMessage(errorMsg);
            Alert.alert("Đăng ký không thành công", errorMsg);
        } finally {
            setLoading(false);
        }
    };

    /** Xử lý nút Quay lại theo từng bước (`verify` -> `form` -> `select_role` -> màn trước). */
    const handleBack = () => {
        if (step === "verify") {
            setStep("form");
            return;
        }
        if (step === "form") {
            setStep("select_role");
            return;
        }
        // Quay lại màn hình trước nếu ngăn xếp điều hướng còn trang trước, ngược lại điều hướng thẳng về Login
        if (navigation.canGoBack()) {
            navigation.goBack();
        } else {
            navigation.navigate("Login");
        }
    };

    // BƯỚC 1: MÀN HÌNH CHỌN VAI TRÒ
    if (step === "select_role") {
        return (
            <RegisterRoleSelectStep
                accountType={accountType}
                onSelectRole={setAccountType}
                onContinue={handleChooseRole}
                onBack={handleBack}
                onGoToLogin={() => navigation.navigate("Login")}
            />
        );
    }

    // BƯỚC 2 & 3: FORM ĐĂNG KÝ VÀ XÁC THỰC OTP
    return (
        <SafeAreaView style={styles.safeArea}>
            <KeyboardAvoidingView
                behavior={Platform.OS === "ios" ? "padding" : "height"}
                style={styles.flex}
            >
                <ScrollView
                    contentContainerStyle={styles.scrollContent}
                    showsVerticalScrollIndicator={false}
                >
                    {/* Header & Nút Quay lại */}
                    <View style={styles.headerSection}>
                        <TouchableOpacity
                            style={styles.backButton}
                            accessibilityRole="button"
                            accessibilityLabel="Quay lại"
                            onPress={handleBack}
                        >
                            <Ionicons
                                name="arrow-back"
                                size={step === "verify" ? 28 : 24}
                                color="#2F2F2F"
                            />
                        </TouchableOpacity>

                        <Text
                            style={[
                                styles.welcomeTitle,
                                step === "verify" && styles.verifyTitle,
                            ]}
                        >
                            {step === "verify"
                                ? "Xác minh số điện thoại."
                                : accountType === "doctor"
                                  ? "Đăng ký Bác sĩ gia đình"
                                  : "Đăng ký tài khoản"}
                        </Text>

                        <Text
                            style={[
                                styles.subtitle,
                                step === "verify" && styles.verifySubtitle,
                            ]}
                        >
                            {step === "verify"
                                ? `Nhập mã xác minh gồm 6 chữ số được gửi tới số điện thoại ${phone}.`
                                : accountType === "doctor"
                                  ? "Dành cho Bác sĩ & Chuyên gia y tế đồng hành chăm sóc sức khỏe người cao tuổi."
                                  : "Hệ thống Smart Elderly Care AI kết nối người cao tuổi, gia đình và bác sĩ chăm sóc chuyên khoa."}
                        </Text>
                    </View>

                    {/* MÀN HÌNH 2: FORM ĐĂNG KÝ */}
                    {step === "form" && (
                        <RegisterFormStep
                            accountType={accountType}
                            fullName={fullName}
                            setFullName={(val) => {
                                setFullName(val);
                                // Xóa thông báo lỗi cũ ngay khi người dùng sửa lại họ tên để tránh gây nhiễu trên biểu mẫu
                                if (errorMessage) setErrorMessage(null);
                            }}
                            phone={phone}
                            setPhone={(val) => {
                                setPhone(val);
                                // Xóa thông báo lỗi cũ ngay khi người dùng chỉnh sửa lại số điện thoại trên form đăng ký
                                if (errorMessage) setErrorMessage(null);
                            }}
                            password={password}
                            setPassword={(val) => {
                                setPassword(val);
                                // Xóa thông báo lỗi cũ ngay khi người dùng thay đổi nội dung ô nhập mật khẩu đăng ký
                                if (errorMessage) setErrorMessage(null);
                            }}
                            confirmPassword={confirmPassword}
                            setConfirmPassword={(val) => {
                                setConfirmPassword(val);
                                // Xóa thông báo lỗi cũ ngay khi người dùng chỉnh sửa lại ô xác nhận mật khẩu trên form
                                if (errorMessage) setErrorMessage(null);
                            }}
                            showPassword={showPassword}
                            setShowPassword={setShowPassword}
                            showConfirmPassword={showConfirmPassword}
                            setShowConfirmPassword={setShowConfirmPassword}
                            cchnNumber={cchnNumber}
                            setCchnNumber={(val) => {
                                setCchnNumber(val);
                                // Xóa thông báo lỗi đăng ký cũ ngay khi người dùng sửa lại số chứng chỉ hành nghề.
                                if (errorMessage) setErrorMessage(null);
                            }}
                            workplace={workplace}
                            setWorkplace={setWorkplace}
                            specialty={specialty}
                            setSpecialty={setSpecialty}
                            verifyingCchn={verifyingCchn}
                            cchnVerifiedInfo={cchnVerifiedInfo}
                            setCchnVerifiedInfo={setCchnVerifiedInfo}
                            loading={loading}
                            errorMessage={errorMessage}
                            onCheckCchn={handleCheckCchn}
                            onSubmit={handleRegister}
                            onChangeRole={() => setStep("select_role")}
                            onNavigateToLogin={() =>
                                navigation.navigate("Login", {
                                    registeredPhone: phone.trim(),
                                })
                            }
                            onBlurPhone={handleBlurPhone}
                        />
                    )}

                    {/* MÀN HÌNH 3: XÁC MINH OTP */}
                    {step === "verify" && (
                        <RegisterVerifyOtpStep
                            phone={phone}
                            otp={otp}
                            setOtp={(val) => {
                                setOtp(val);
                                // Xóa thông báo lỗi xác thực cũ ngay khi người dùng nhập lại mã OTP.
                                if (errorMessage) setErrorMessage(null);
                            }}
                            resendSeconds={resendSeconds}
                            loading={loading}
                            errorMessage={errorMessage}
                            onResendOtp={resendOtp}
                            onSubmit={completeRegistration}
                        />
                    )}

                    {/* Footer chuyển sang Đăng nhập */}
                    <View style={styles.footerContainer}>
                        <TouchableOpacity
                            style={styles.loginLink}
                            onPress={() => navigation.navigate("Login")}
                            activeOpacity={0.7}
                        >
                            {step === "verify" ? (
                                <Text
                                    style={[
                                        styles.loginHighlight,
                                        styles.verifyLoginText,
                                    ]}
                                >
                                    Quay lại màn hình đăng nhập
                                </Text>
                            ) : (
                                <Text style={styles.loginText}>
                                    Tôi đã có tài khoản.{" "}
                                    <Text style={styles.loginHighlight}>
                                        Đăng nhập
                                    </Text>
                                </Text>
                            )}
                        </TouchableOpacity>
                    </View>
                </ScrollView>
            </KeyboardAvoidingView>
        </SafeAreaView>
    );
}

const styles = StyleSheet.create({
    safeArea: {
        flex: 1,
        backgroundColor: "#FAFAFC",
    },
    flex: {
        flex: 1,
    },
    scrollContent: {
        paddingHorizontal: 22,
        paddingTop: Platform.OS === "android" ? 24 : 12,
        paddingBottom: 36,
    },
    headerSection: {
        marginBottom: 20,
    },
    backButton: {
        height: 40,
        width: 40,
        justifyContent: "center",
        alignItems: "flex-start",
        marginBottom: 8,
    },
    stepBadge: {
        flexDirection: "row",
        alignItems: "center",
        alignSelf: "flex-start",
        backgroundColor: "#FFF7ED",
        borderWidth: 1,
        borderColor: "#FED7AA",
        borderRadius: 20,
        paddingVertical: 4,
        paddingHorizontal: 10,
        marginBottom: 10,
        gap: 6,
    },
    stepBadgeDot: {
        width: 6,
        height: 6,
        borderRadius: 3,
        backgroundColor: "#FF7A00",
    },
    stepBadgeText: {
        fontSize: 11,
        fontWeight: "800",
        color: "#EA580C",
        letterSpacing: 0.5,
    },
    welcomeTitle: {
        color: "#0F172A",
        fontSize: 25,
        fontWeight: "800",
        marginBottom: 8,
        letterSpacing: -0.3,
    },
    subtitle: {
        color: "#64748B",
        fontSize: 13.5,
        lineHeight: 20,
    },
    footerContainer: {
        marginTop: "auto",
        paddingTop: 20,
    },
    loginLink: {
        alignItems: "center",
        justifyContent: "center",
        paddingVertical: 6,
    },
    loginText: {
        color: "#64748B",
        fontSize: 14,
    },
    loginHighlight: {
        color: "#FF7A00",
        fontWeight: "700",
    },
    verifyTitle: {
        fontSize: 28,
        fontWeight: "800",
        color: "#2F2F2F",
        marginBottom: 10,
    },
    verifySubtitle: {
        fontSize: 16,
        lineHeight: 23,
        color: "#4B5563",
        maxWidth: 350,
    },
    verifyLoginText: {
        fontSize: 16,
        fontWeight: "500",
    },
});
