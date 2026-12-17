// Turn-local directory presentation for Ratkin members. Only names are kept.
// This is not a permission boundary. Full listing and explicit paths still work.
struct MemberListing {
    std::set<std::string> assigned, opened, references, entry_folders;

    static std::string key(std::string path) {
        if (path == ".") return {};
        return ascii_lower(normalize_rel_slash(std::move(path)));
    }
    static std::string folder(const std::string& path) {
        return path.substr(0, path.rfind('/') + 1);
    }
    void record(const std::string& path, const std::string& body) {
        if (assigned.empty()) return;
        const auto file = key(path);
        const auto prefix = folder(file);
        opened.insert(file);
        if (assigned.contains(file)) entry_folders.insert(prefix);
        // Extract exact candidate names. Never follow links, resolve a token
        // on disk or infer an extra path from a quoted filename's suffix.
        for (auto& token : member_input_tokens(body)) {
            if (references.size() >= 256) break;
            if (token.size() > 180 || token.find('.') == token.npos) continue;
            auto name = key(std::move(token));
            if (name.empty() || name.find("..") != name.npos || name.find_first_of(":*?|") != name.npos) continue;
            references.insert(prefix + name);
            if (!prefix.empty()) references.insert(std::move(name));
        }
    }
    std::size_t focus(const Json& args, std::string& output) const {
        if (entry_folders.empty() || str(args,"scope") != "project" || flag(args,"allEntries")) return 0;
        auto prefix = key(str(args,"path"));
        if (!prefix.empty() && !prefix.ends_with('/')) prefix += '/';
        if (!entry_folders.contains(prefix)) return 0;
        auto listing = Json::parse(output);
        A related;
        bool linked = false;
        for (const auto& item : listing.as_array()) {
            const auto file = prefix + key(str(item,"name"));
            const auto cited = references.contains(file);
            if (cited && !flag(item,"directory") && !assigned.contains(file)) linked = true;
            if (flag(item,"directory") || assigned.contains(file) || opened.contains(file) || cited)
                related.push_back(item);
        }
        // A named file alone does not imply a directed task. Require a real
        // sibling reference, so ordinary discovery keeps its normal results.
        if (!linked || related.size() == listing.as_array().size()) return 0;
        const auto omitted = listing.as_array().size() - related.size();
        output = Json(std::move(related)).dump();
        return omitted;
    }
};
