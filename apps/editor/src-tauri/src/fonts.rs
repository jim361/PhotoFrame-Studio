#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FontFamily {
    name: String,
    korean_name: Option<String>,
}

#[tauri::command]
pub async fn desktop_font_families() -> Result<Vec<FontFamily>, String> {
    #[cfg(windows)]
    {
        tauri::async_runtime::spawn_blocking(installed_families)
            .await
            .map_err(|_| "Windows 글꼴 목록을 읽지 못했습니다.".to_owned())?
    }
    #[cfg(not(windows))]
    Err("설치 글꼴 선택은 Windows 앱에서 사용할 수 있습니다.".into())
}

#[cfg(windows)]
fn installed_families() -> Result<Vec<FontFamily>, String> {
    use std::collections::BTreeMap;
    use windows::Win32::Graphics::DirectWrite::{
        DWRITE_FACTORY_TYPE_SHARED, DWriteCreateFactory, IDWriteFactory,
    };
    use windows::core::w;

    let read_error = |_| "Windows 글꼴 목록을 읽지 못했습니다.".to_owned();
    // DirectWrite owns the COM interfaces and writes into initialized output buffers.
    unsafe {
        let factory: IDWriteFactory =
            DWriteCreateFactory(DWRITE_FACTORY_TYPE_SHARED).map_err(read_error)?;
        let mut collection = None;
        factory.GetSystemFontCollection(&mut collection, true).map_err(read_error)?;
        let collection = collection.ok_or("Windows 글꼴 목록을 읽지 못했습니다.")?;
        let mut families = BTreeMap::<String, Option<String>>::new();
        for index in 0..collection.GetFontFamilyCount() {
            let names = collection.GetFontFamily(index).map_err(read_error)?
                .GetFamilyNames().map_err(read_error)?;
            if names.GetCount() == 0 {
                continue;
            }
            let locale_slot = |locale| {
                let mut slot = 0;
                let mut found = false.into();
                names.FindLocaleName(locale, &mut slot, &mut found).map_err(read_error)?;
                Ok::<_, String>(found.as_bool().then_some(slot))
            };
            let name_at = |slot| {
                let len = names.GetStringLength(slot).map_err(read_error)? as usize;
                if len == 0 || len > 255 {
                    return Ok::<_, String>(None);
                }
                let mut text = vec![0; len + 1];
                names.GetString(slot, &mut text).map_err(read_error)?;
                Ok(String::from_utf16(&text[..len]).ok())
            };
            // Keep the saved family key stable across locales and expose Korean only as a label.
            let Some(name) = name_at(locale_slot(w!("en-us"))?.unwrap_or(0))? else { continue };
            let korean_slot = match locale_slot(w!("ko-kr"))? {
                Some(slot) => Some(slot),
                None => locale_slot(w!("ko"))?,
            };
            let korean_name = korean_slot.map(name_at).transpose()?.flatten().filter(|alias| alias != &name);
            let entry = families.entry(name).or_default();
            if entry.is_none() {
                *entry = korean_name;
            }
        }
        Ok(families.into_iter().map(|(name, korean_name)| FontFamily { name, korean_name }).collect())
    }
}
