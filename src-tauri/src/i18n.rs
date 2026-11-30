//! The few texts the Rust side shows itself (the tray menu and tooltip,
//! Windows notifications), in the interface's language. Everything else is
//! translated in the interface (src/lib/de.ts, es.ts, fr.ts).

use std::sync::atomic::{AtomicU8, Ordering};

static LANG: AtomicU8 = AtomicU8::new(0);

pub fn set(lang: &str) {
    LANG.store(
        match lang {
            "de" => 1,
            "es" => 2,
            "fr" => 3,
            _ => 0,
        },
        Ordering::Relaxed,
    );
}

/// The text for `key` in the current language; `{0}`, `{1}` are filled from `args`.
pub fn tr(key: &str, args: &[&str]) -> String {
    let lang = LANG.load(Ordering::Relaxed) as usize;
    let text = TABLE.iter().find(|row| row[0] == key).map(|row| row[lang]).unwrap_or(key);
    let mut out = text.to_string();
    for (i, a) in args.iter().enumerate() {
        out = out.replace(&format!("{{{i}}}"), a);
    }
    out
}

/// English, German, Spanish, French.
const TABLE: &[[&str; 4]] = &[
    ["Show Tasq Studio", "Tasq Studio anzeigen", "Mostrar Tasq Studio", "Afficher Tasq Studio"],
    ["Mini mode", "Minimodus", "Modo mini", "Mode mini"],
    ["Quit", "Beenden", "Salir", "Quitter"],
    ["CPU {0}% · Memory {1}%", "CPU {0} % · Arbeitsspeicher {1} %", "CPU {0} % · Memoria {1} %", "Processeur {0} % · Mémoire {1} %"],
    ["{0} is using a lot of CPU", "{0} belastet die CPU stark", "{0} está usando mucha CPU", "{0} utilise beaucoup le processeur"],
    ["{0} is using a lot of memory", "{0} belegt viel Arbeitsspeicher", "{0} está usando mucha memoria", "{0} utilise beaucoup de mémoire"],
    ["The processor is very busy", "Der Prozessor ist stark ausgelastet", "El procesador está muy ocupado", "Le processeur est très occupé"],
    ["Memory is running low", "Der Arbeitsspeicher wird knapp", "Queda poca memoria", "La mémoire vient à manquer"],
    ["{0}% of all processors (PID {1})", "{0} % aller Prozessoren (PID {1})", "{0} % de todos los procesadores (PID {1})", "{0} % de tous les processeurs (PID {1})"],
    ["{0} GB (PID {1})", "{0} GB (PID {1})", "{0} GB (PID {1})", "{0} Go (PID {1})"],
    ["{0}% in use", "{0} % belegt", "{0} % en uso", "{0} % utilisés"],
];

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn translates_and_fills_in() {
        set("de");
        assert_eq!(tr("Quit", &[]), "Beenden");
        assert_eq!(tr("{0}% in use", &["93"]), "93 % belegt");
        set("fr");
        assert_eq!(tr("{0} GB (PID {1})", &["4.2", "77"]), "4.2 Go (PID 77)");
        set("en");
        assert_eq!(tr("Not in the table", &[]), "Not in the table");
        for row in TABLE {
            let holes = |s: &str| (0..3).filter(|i| s.contains(&format!("{{{i}}}"))).count();
            assert!(row.iter().all(|s| holes(s) == holes(row[0])), "placeholders kept in {row:?}");
        }
    }
}
