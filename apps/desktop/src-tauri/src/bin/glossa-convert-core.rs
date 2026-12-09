fn main() {
    if let Err(error) = glossa_lib::document_conversion_cli() {
        eprintln!("{error}");
        std::process::exit(1);
    }
}
