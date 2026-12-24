//! Task 32：网络环境感知——计量网络检测与自动暂停决策。
//!
//! 设计要点（AGENTS.md §1 §3 §7 §8）：
//! - 不引入遥测或用户跟踪；检测结果仅用于本地暂停决策。
//! - 检测方法：Windows 平台直接调用原生 COM `INetworkCostManager::GetCost`
//!   （`CLSID_NetworkListManager` / `netprofm.dll`），零子进程启动、亚毫秒级耗时、
//!   不触发 PowerShell/.NET 冷启动与内存尖峰。
//!   `NLM_CONNECTION_COST_FIXED` (0x2) / `NLM_CONNECTION_COST_VARIABLE` (0x4) 视为计量；
//!   `Unrestricted`、`Unknown` 与检测失败一律视为非计量（安全回退，避免误暂停用户任务）。
//! - 非 Windows 平台返回 `Ok(false)`。
//! - 仅在开启计量网络自动暂停且存在活动下载（或需复位已恢复状态）时按需触发，
//!   空闲后台零唤醒。
//! - 不向日志写入 Cookie / Authorization / 代理密码等敏感信息。

/// Windows `NLM_CONNECTION_COST` 标志位常量（`netlistmgr.h`）。
pub const NLM_CONNECTION_COST_UNKNOWN: u32 = 0x0;
pub const NLM_CONNECTION_COST_UNRESTRICTED: u32 = 0x1;
pub const NLM_CONNECTION_COST_FIXED: u32 = 0x2;
pub const NLM_CONNECTION_COST_VARIABLE: u32 = 0x4;

/// 纯函数：根据 Windows `NLM_CONNECTION_COST` 位标志判定当前连接是否为计量网络。
///
/// 仅当 `FIXED` 或 `VARIABLE` 位被置位时判定为计量；`UNKNOWN`、`UNRESTRICTED` 等一律视为非计量。
pub fn is_metered_cost_flags(cost: u32) -> bool {
    (cost & (NLM_CONNECTION_COST_FIXED | NLM_CONNECTION_COST_VARIABLE)) != 0
}

/// 检测当前互联网连接是否为计量网络。
///
/// - Windows：通过原生 COM `INetworkCostManager::GetCost` 读取网络计费类型（零子进程）。
/// - 非 Windows：直接返回 `Ok(false)`。
/// - 检测失败（COM 不可用、服务未启动、无连接）：返回 `Ok(false)`。
///
/// 返回 `Err(_)` 仅用于"调用方应中止"的严重错误；本实现尽量返回 `Ok(bool)`
/// 以保证检测不会因为偶发失败而中断。
pub async fn detect_metered_network() -> Result<bool, String> {
    #[cfg(not(windows))]
    {
        Ok(false)
    }
    #[cfg(windows)]
    {
        detect_metered_network_windows().await
    }
}

#[cfg(windows)]
async fn detect_metered_network_windows() -> Result<bool, String> {
    match tokio::task::spawn_blocking(detect_metered_network_com).await {
        Ok(is_metered) => Ok(is_metered),
        Err(_) => Ok(false),
    }
}

#[cfg(windows)]
fn detect_metered_network_com() -> bool {
    use core::ffi::c_void;
    use windows_core::{GUID, HRESULT};

    const COINIT_MULTITHREADED: u32 = 0x0;
    const CLSCTX_ALL: u32 = 0x17;
    const S_OK: i32 = 0;
    const S_FALSE: i32 = 1;
    const RPC_E_CHANGED_MODE: i32 = -2147417850; // 0x80010106

    const CLSID_NETWORK_LIST_MANAGER: GUID =
        GUID::from_u128(0xDCB00C01_570F_4A9B_8D69_199FDBA5723B);
    const IID_INETWORK_COST_MANAGER: GUID =
        GUID::from_u128(0xDCB00008_570F_4A9B_8D69_199FDBA5723B);

    #[windows_core::interface("dcb00008-570f-4a9b-8d69-199fdba5723b")]
    unsafe trait INetworkCostManager: windows_core::IUnknown {
        fn get_cost(&self, cost: *mut u32, dest_ip_addr: *const c_void) -> HRESULT;
    }

    #[link(name = "ole32")]
    extern "system" {
        fn CoInitializeEx(pv_reserved: *const c_void, dw_co_init: u32) -> i32;
        fn CoUninitialize();
        fn CoCreateInstance(
            rclsid: *const GUID,
            p_unk_outer: *mut c_void,
            dw_cls_context: u32,
            riid: *const GUID,
            ppv: *mut *mut c_void,
        ) -> i32;
    }

    struct ComGuard(bool);
    impl Drop for ComGuard {
        fn drop(&mut self) {
            if self.0 {
                unsafe { CoUninitialize() };
            }
        }
    }

    let hr_init = unsafe { CoInitializeEx(std::ptr::null(), COINIT_MULTITHREADED) };
    let should_uninit = hr_init == S_OK || hr_init == S_FALSE;
    if !should_uninit && hr_init != RPC_E_CHANGED_MODE {
        return false;
    }
    let _com_guard = ComGuard(should_uninit);

    let mut raw: *mut c_void = std::ptr::null_mut();
    let hr_create = unsafe {
        CoCreateInstance(
            &CLSID_NETWORK_LIST_MANAGER,
            std::ptr::null_mut(),
            CLSCTX_ALL,
            &IID_INETWORK_COST_MANAGER,
            &mut raw,
        )
    };
    if hr_create < 0 || raw.is_null() {
        return false;
    }

    // SAFETY: `CoCreateInstance` returned S_OK with a valid owning `INetworkCostManager` pointer.
    let manager: INetworkCostManager = unsafe { windows_core::Interface::from_raw(raw) };
    let mut cost: u32 = 0;
    let hr_cost = unsafe { manager.get_cost(&mut cost, std::ptr::null()) };
    drop(manager);

    if hr_cost.is_err() {
        return false;
    }
    is_metered_cost_flags(cost)
}

/// 纯函数：判定后台计量网络监测循环当前是否需要定时监测。
///
/// 当开关关闭，或既无活动下载又无待清理的计量标记时返回 `false`，后台循环可无限期休眠。
pub fn should_monitor_metered_network(
    metered_auto_pause: bool,
    has_active_downloads: bool,
    was_metered: bool,
    user_resumed_after_metered: bool,
) -> bool {
    if !metered_auto_pause {
        return false;
    }
    has_active_downloads || was_metered || user_resumed_after_metered
}

/// Task 32.4：纯函数——根据设置、网络状态与用户标记判断是否应自动暂停。
///
/// 决策矩阵：
/// - 计量网络 + 开关开 + 用户未恢复 → 暂停
/// - 计量网络 + 开关关 → 不暂停
/// - 非计量网络 → 不暂停
/// - 用户已恢复（user_resumed_after_metered = true）→ 不自动暂停
///   （用户已在计量网络下手动恢复，不再自动暂停，直到网络变为非计量时清零标记）
pub fn should_pause_for_metered(
    metered_auto_pause: bool,
    is_metered: bool,
    user_resumed_after_metered: bool,
) -> bool {
    metered_auto_pause && is_metered && !user_resumed_after_metered
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pauses_when_metered_and_enabled_and_not_resumed() {
        // 计量网络 + 开关开 + 用户未恢复 → 暂停
        assert!(should_pause_for_metered(true, true, false));
    }

    #[test]
    fn does_not_pause_when_switch_off() {
        // 计量网络 + 开关关 → 不暂停
        assert!(!should_pause_for_metered(false, true, false));
    }

    #[test]
    fn does_not_pause_when_not_metered() {
        // 非计量网络 → 不暂停
        assert!(!should_pause_for_metered(true, false, false));
    }

    #[test]
    fn does_not_pause_when_user_resumed() {
        // 用户已恢复 → 不自动暂停（即使仍是计量网络）
        assert!(!should_pause_for_metered(true, true, true));
    }

    #[test]
    fn does_not_pause_when_switch_off_and_user_resumed() {
        // 开关关 + 用户已恢复：双重否决，应不暂停
        assert!(!should_pause_for_metered(false, true, true));
    }

    #[test]
    fn does_not_pause_when_not_metered_and_user_resumed() {
        // 非计量 + 用户已恢复：不暂停
        assert!(!should_pause_for_metered(true, false, true));
    }

    #[test]
    fn does_not_pause_when_all_conditions_false() {
        // 全部条件 false：不暂停
        assert!(!should_pause_for_metered(false, false, false));
    }

    /// Task 32.4：模拟计量网络检测——通过纯函数验证决策逻辑，
    /// 不依赖真实 Windows API（CI 可能不在 Windows 上运行）。
    #[test]
    fn simulated_metered_decision_matrix() {
        // (metered_auto_pause, is_metered, user_resumed_after_metered) -> expected
        let cases: &[(bool, bool, bool, bool)] = &[
            (true, true, false, true),    // 标准场景：应暂停
            (true, true, true, false),    // 用户已恢复：不暂停
            (true, false, false, false),  // 非计量：不暂停
            (true, false, true, false),   // 非计量 + 用户已恢复：不暂停
            (false, true, false, false),  // 开关关：不暂停
            (false, true, true, false),   // 开关关 + 用户已恢复：不暂停
            (false, false, false, false), // 全 false：不暂停
            (false, false, true, false),  // 全 false 但用户已恢复：不暂停
        ];
        for (auto_pause, is_metered, user_resumed, expected) in cases {
            let actual = should_pause_for_metered(*auto_pause, *is_metered, *user_resumed);
            assert_eq!(
                actual, *expected,
                "should_pause_for_metered({auto_pause}, {is_metered}, {user_resumed}) = {actual}, expected {expected}"
            );
        }
    }

    /// 非 Windows 平台 detect_metered_network 返回 false（在 CI 上验证安全回退）。
    /// Windows 平台在 CI 上可能无网络连接，也应当安全回退到 false，不报错。
    #[tokio::test]
    async fn detect_metered_network_returns_ok_on_any_platform() {
        let start = std::time::Instant::now();
        let result = detect_metered_network().await;
        assert!(
            result.is_ok(),
            "detect_metered_network should never return Err"
        );
        // 原生 COM 实现不应拉起 PowerShell，耗时应在 1 秒以内
        assert!(
            start.elapsed() < std::time::Duration::from_secs(1),
            "native metered network check took too long: {:?}",
            start.elapsed()
        );
    }

    #[test]
    fn metered_cost_flags_classify_fixed_and_variable_only() {
        assert!(!is_metered_cost_flags(NLM_CONNECTION_COST_UNKNOWN));
        assert!(!is_metered_cost_flags(NLM_CONNECTION_COST_UNRESTRICTED));
        assert!(is_metered_cost_flags(NLM_CONNECTION_COST_FIXED));
        assert!(is_metered_cost_flags(NLM_CONNECTION_COST_VARIABLE));
        assert!(is_metered_cost_flags(NLM_CONNECTION_COST_FIXED | 0x40000));
        assert!(!is_metered_cost_flags(NLM_CONNECTION_COST_UNRESTRICTED | 0x40000));
    }

    #[test]
    fn idle_background_skips_metered_network_monitoring() {
        assert!(!should_monitor_metered_network(true, false, false, false));
        assert!(!should_monitor_metered_network(false, true, true, true));
        assert!(should_monitor_metered_network(true, true, false, false));
        assert!(should_monitor_metered_network(true, false, true, false));
        assert!(should_monitor_metered_network(true, false, false, true));
    }
}
