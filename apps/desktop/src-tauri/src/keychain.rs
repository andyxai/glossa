/**
 * 系统钥匙串读写。密钥只进系统凭据存储，不写配置/日志/备份。
 * macOS 直接调用 Security.framework；Windows 走 Credential Manager；
 * Linux 走 Secret Service（D-Bus）。移动端尚未接入，明确报错而不是明文降级。
 */
#[cfg(target_os = "macos")]
mod platform {
    use std::ffi::c_void;

    type OSStatus = i32;
    type CFTypeRef = *const c_void;

    const ERR_SEC_SUCCESS: OSStatus = 0;
    const ERR_SEC_DUPLICATE_ITEM: OSStatus = -25299;
    const ERR_SEC_ITEM_NOT_FOUND: OSStatus = -25300;

    #[link(name = "Security", kind = "framework")]
    extern "C" {
        fn SecKeychainAddGenericPassword(
            keychain: CFTypeRef,
            service_name_length: u32,
            service_name: *const u8,
            account_name_length: u32,
            account_name: *const u8,
            password_length: u32,
            password_data: *const c_void,
            item_ref: *mut *mut c_void,
        ) -> OSStatus;

        fn SecKeychainFindGenericPassword(
            keychain_or_array: CFTypeRef,
            service_name_length: u32,
            service_name: *const u8,
            account_name_length: u32,
            account_name: *const u8,
            password_length: *mut u32,
            password_data: *mut *mut c_void,
            item_ref: *mut *mut c_void,
        ) -> OSStatus;

        fn SecKeychainItemModifyContent(
            item_ref: *mut c_void,
            attr_list: *const c_void,
            length: u32,
            data: *const c_void,
        ) -> OSStatus;

        fn SecKeychainItemDelete(item_ref: *mut c_void) -> OSStatus;

        fn SecKeychainItemFreeContent(attr_list: *mut c_void, data: *mut c_void);
    }

    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFRelease(cf: CFTypeRef);
    }

    fn find(service: &str, account: &str) -> Result<(Option<String>, *mut c_void), String> {
        let mut length: u32 = 0;
        let mut data: *mut c_void = std::ptr::null_mut();
        let mut item: *mut c_void = std::ptr::null_mut();
        let status = unsafe {
            SecKeychainFindGenericPassword(
                std::ptr::null(),
                service.len() as u32,
                service.as_ptr(),
                account.len() as u32,
                account.as_ptr(),
                &mut length,
                &mut data,
                &mut item,
            )
        };
        if status == ERR_SEC_ITEM_NOT_FOUND {
            return Ok((None, std::ptr::null_mut()));
        }
        if status != ERR_SEC_SUCCESS {
            return Err(format!("读取钥匙串失败：{status}"));
        }
        let secret = if data.is_null() {
            None
        } else {
            let bytes = unsafe { std::slice::from_raw_parts(data as *const u8, length as usize) };
            let value = String::from_utf8(bytes.to_vec());
            unsafe { SecKeychainItemFreeContent(std::ptr::null_mut(), data) };
            match value {
                Ok(text) => Some(text),
                Err(_) => {
                    if !item.is_null() {
                        unsafe { CFRelease(item) };
                    }
                    return Err("钥匙串内容不是合法 UTF-8".to_string());
                }
            }
        };
        Ok((secret, item))
    }

    pub fn set_secret(service: &str, account: &str, secret: &str) -> Result<(), String> {
        let mut item: *mut c_void = std::ptr::null_mut();
        let status = unsafe {
            SecKeychainAddGenericPassword(
                std::ptr::null(),
                service.len() as u32,
                service.as_ptr(),
                account.len() as u32,
                account.as_ptr(),
                secret.len() as u32,
                secret.as_ptr() as *const c_void,
                &mut item,
            )
        };
        if !item.is_null() {
            unsafe { CFRelease(item) };
        }
        match status {
            ERR_SEC_SUCCESS => Ok(()),
            ERR_SEC_DUPLICATE_ITEM => {
                let (_, existing) = find(service, account)?;
                if existing.is_null() {
                    return Err("更新钥匙串失败：条目不存在".to_string());
                }
                let updated = unsafe {
                    SecKeychainItemModifyContent(
                        existing,
                        std::ptr::null(),
                        secret.len() as u32,
                        secret.as_ptr() as *const c_void,
                    )
                };
                unsafe { CFRelease(existing) };
                if updated == ERR_SEC_SUCCESS {
                    Ok(())
                } else {
                    Err(format!("更新钥匙串失败：{updated}"))
                }
            }
            code => Err(format!("写入钥匙串失败：{code}")),
        }
    }

    pub fn get_secret(service: &str, account: &str) -> Result<Option<String>, String> {
        let (secret, item) = find(service, account)?;
        if !item.is_null() {
            unsafe { CFRelease(item) };
        }
        Ok(secret)
    }

    pub fn delete_secret(service: &str, account: &str) -> Result<bool, String> {
        let (_, item) = find(service, account)?;
        if item.is_null() {
            return Ok(false);
        }
        let status = unsafe { SecKeychainItemDelete(item) };
        unsafe { CFRelease(item) };
        if status == ERR_SEC_SUCCESS {
            Ok(true)
        } else {
            Err(format!("删除钥匙串条目失败：{status}"))
        }
    }
}

/**
 * Windows Credential Manager。TargetName 是唯一键，service 与 account 合成一个；
 * CredWriteW 自带 upsert 语义，不需要先查再改。
 */
#[cfg(target_os = "windows")]
mod platform {
    use windows_sys::Win32::Foundation::{GetLastError, ERROR_NOT_FOUND};
    use windows_sys::Win32::Security::Credentials::{
        CredDeleteW, CredFree, CredReadW, CredWriteW, CREDENTIALW, CRED_MAX_CREDENTIAL_BLOB_SIZE,
        CRED_PERSIST_LOCAL_MACHINE, CRED_TYPE_GENERIC,
    };

    fn wide(text: &str) -> Vec<u16> {
        text.encode_utf16().chain(std::iter::once(0)).collect()
    }

    fn target_name(service: &str, account: &str) -> Vec<u16> {
        wide(&format!("{service}/{account}"))
    }

    pub fn set_secret(service: &str, account: &str, secret: &str) -> Result<(), String> {
        let mut blob = secret.as_bytes().to_vec();
        if blob.len() > CRED_MAX_CREDENTIAL_BLOB_SIZE as usize {
            return Err(format!(
                "密钥长度 {} 字节超出 Windows 凭据管理器上限 {} 字节",
                blob.len(),
                CRED_MAX_CREDENTIAL_BLOB_SIZE
            ));
        }
        let mut target = target_name(service, account);
        let mut user = wide(account);
        let credential = CREDENTIALW {
            Type: CRED_TYPE_GENERIC,
            TargetName: target.as_mut_ptr(),
            CredentialBlobSize: blob.len() as u32,
            CredentialBlob: blob.as_mut_ptr(),
            Persist: CRED_PERSIST_LOCAL_MACHINE,
            UserName: user.as_mut_ptr(),
            ..Default::default()
        };
        if unsafe { CredWriteW(&credential, 0) } == 0 {
            return Err(format!("写入系统凭据失败：Windows 错误 {}", unsafe {
                GetLastError()
            }));
        }
        Ok(())
    }

    pub fn get_secret(service: &str, account: &str) -> Result<Option<String>, String> {
        let target = target_name(service, account);
        let mut credential: *mut CREDENTIALW = std::ptr::null_mut();
        if unsafe { CredReadW(target.as_ptr(), CRED_TYPE_GENERIC, 0, &mut credential) } == 0 {
            let code = unsafe { GetLastError() };
            if code == ERROR_NOT_FOUND {
                return Ok(None);
            }
            return Err(format!("读取系统凭据失败：Windows 错误 {code}"));
        }
        if credential.is_null() {
            return Err("读取系统凭据失败：返回空指针".to_string());
        }
        let decoded = unsafe {
            let cred = &*credential;
            let bytes = if cred.CredentialBlob.is_null() || cred.CredentialBlobSize == 0 {
                &[][..]
            } else {
                std::slice::from_raw_parts(cred.CredentialBlob, cred.CredentialBlobSize as usize)
            };
            String::from_utf8(bytes.to_vec())
        };
        unsafe { CredFree(credential as *const std::ffi::c_void) };
        decoded
            .map(Some)
            .map_err(|_| "系统凭据内容不是合法 UTF-8".to_string())
    }

    pub fn delete_secret(service: &str, account: &str) -> Result<bool, String> {
        let target = target_name(service, account);
        if unsafe { CredDeleteW(target.as_ptr(), CRED_TYPE_GENERIC, 0) } != 0 {
            return Ok(true);
        }
        let code = unsafe { GetLastError() };
        if code == ERROR_NOT_FOUND {
            return Ok(false);
        }
        Err(format!("删除系统凭据失败：Windows 错误 {code}"))
    }
}

/**
 * Linux Secret Service。用 blocking API（内部由 zbus 的 async-io 运行时驱动），
 * Dh 会话加密由 crypto-rust 提供，不依赖 OpenSSL。
 * 没有可用密钥环时明确报错，绝不降级为明文存储。
 */
#[cfg(target_os = "linux")]
mod platform {
    use secret_service::blocking::SecretService;
    use secret_service::{EncryptionType, Error};
    use std::collections::HashMap;

    const CONTENT_TYPE: &str = "text/plain; charset=utf-8";

    fn attributes<'a>(service: &'a str, account: &'a str) -> HashMap<&'a str, &'a str> {
        HashMap::from([
            ("application", "glossa"),
            ("service", service),
            ("account", account),
        ])
    }

    fn describe(error: Error) -> String {
        match error {
            Error::Unavailable => "未检测到系统密钥环（Secret Service）。请安装并启动 gnome-keyring 或 KeePassXC 后重试；密钥不会以明文保存。".to_string(),
            Error::Locked => "系统密钥环已锁定，请先解锁后重试。".to_string(),
            Error::Prompt | Error::PromptDisconnected => {
                "系统密钥环授权被取消，密钥未保存。".to_string()
            }
            other => format!("系统密钥环操作失败：{other}"),
        }
    }

    pub fn set_secret(service: &str, account: &str, secret: &str) -> Result<(), String> {
        let ss = SecretService::connect(EncryptionType::Dh).map_err(describe)?;
        let collection = ss.get_any_collection().map_err(describe)?;
        if collection.is_locked().map_err(describe)? {
            collection.unlock().map_err(describe)?;
        }
        let label = format!("{service}/{account}");
        collection
            .create_item(
                &label,
                attributes(service, account),
                secret.as_bytes(),
                true,
                CONTENT_TYPE,
            )
            .map_err(describe)?;
        Ok(())
    }

    pub fn get_secret(service: &str, account: &str) -> Result<Option<String>, String> {
        let ss = SecretService::connect(EncryptionType::Dh).map_err(describe)?;
        let found = ss
            .search_items(attributes(service, account))
            .map_err(describe)?;
        let item = match found.unlocked.into_iter().next() {
            Some(item) => item,
            None => match found.locked.into_iter().next() {
                Some(item) => {
                    item.unlock().map_err(describe)?;
                    item
                }
                None => return Ok(None),
            },
        };
        let bytes = item.get_secret().map_err(describe)?;
        String::from_utf8(bytes)
            .map(Some)
            .map_err(|_| "系统密钥环内容不是合法 UTF-8".to_string())
    }

    pub fn delete_secret(service: &str, account: &str) -> Result<bool, String> {
        let ss = SecretService::connect(EncryptionType::Dh).map_err(describe)?;
        let found = ss
            .search_items(attributes(service, account))
            .map_err(describe)?;
        let mut deleted = false;
        for item in found.unlocked.into_iter().chain(found.locked.into_iter()) {
            if item.is_locked().map_err(describe)? {
                item.unlock().map_err(describe)?;
            }
            item.delete().map_err(describe)?;
            deleted = true;
        }
        Ok(deleted)
    }
}

pub fn set_secret(service: &str, account: &str, secret: &str) -> Result<(), String> {
    #[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
    {
        platform::set_secret(service, account, secret)
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    {
        let _ = (service, account, secret);
        Err("当前平台暂不支持系统钥匙串".to_string())
    }
}

pub fn get_secret(service: &str, account: &str) -> Result<Option<String>, String> {
    #[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
    {
        platform::get_secret(service, account)
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    {
        let _ = (service, account);
        Err("当前平台暂不支持系统钥匙串".to_string())
    }
}

pub fn delete_secret(service: &str, account: &str) -> Result<bool, String> {
    #[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
    {
        platform::delete_secret(service, account)
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    {
        let _ = (service, account);
        Err("当前平台暂不支持系统钥匙串".to_string())
    }
}
