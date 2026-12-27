#pragma once

#include <cstddef>
#include <cstdint>
#include <filesystem>
#include <memory>
#include <optional>
#include <stdexcept>
#include <string>
#include <string_view>
#include <vector>

namespace dimension {

class ImageAssetError final : public std::runtime_error {
public:
    ImageAssetError(int status, std::string code, std::string message);
    [[nodiscard]] int status() const noexcept { return status_; }
    [[nodiscard]] const std::string& code() const noexcept { return code_; }
private:
    int status_;
    std::string code_;
};

struct ImageLimits {
    std::size_t max_bytes = 8U * 1024U * 1024U;
    std::uint32_t max_axis = 8192;
    std::uint64_t max_decoded_pixels = 40U * 1024U * 1024U;
    std::uint32_t max_frames = 256;
};

struct ImageInfo {
    std::string mime;
    std::uint32_t width = 0, height = 0, frames = 1;
    bool animated = false;
    bool operator==(const ImageInfo&) const = default;
};

// No disk writes. Checks PNG/JPEG/GIF/WebP structure and decodes every frame
// through the Windows system codec in bounded strips. MIME is detected from
// bytes, never taken from a filename or the request header. APNG is rejected
// explicitly because the system PNG codec does not validate its extra frames.
// Decoder tolerance is not a claim of complete compressed-bitstream conformance.
[[nodiscard]] ImageInfo inspect_image(std::string_view bytes, ImageLimits = {});

// Work files and original image attachments can be larger than avatars.
// The upload routes, avatar store and model payload keep their own limits.
inline constexpr ImageLimits visual_source_limits{32U*1024U*1024U,16384};
inline constexpr unsigned visual_max_edge=4096;
struct ImageRegion {
    unsigned x=0, y=0, width=0, height=0;
};
struct ImageView {
    // Pixel coordinates within the selected, oriented frame. Crop first so
    // small text and one-pixel marks survive even on very large canvases.
    std::optional<ImageRegion> region;
    std::size_t max_png_bytes=5U*1024U*1024U;
    std::size_t max_tiles=128U*128U; // 32x32 tiles in the model context
    bool metadata_only=false;
    unsigned zoom=1; // optional 2-4x reading aid, allowed only on a selected region
};
struct ImagePreview {
    ImageInfo source;
    std::uint32_t width=0, height=0;
    std::string png;
    unsigned frame_width=0, frame_height=0;
    bool byte_limited=false, context_limited=false;
};
// One decoded frame, without EXIF, comments, profiles or trailing data.
// No enlargement by default. Only the transmitted PNG is ever resampled.
[[nodiscard]] ImagePreview image_preview(std::string_view bytes, unsigned frame_index=0,
                                         unsigned max_edge=visual_max_edge, ImageLimits = {}, ImageView = {});

enum class AvatarScope { Bot, Group };

struct ImageAsset {
    std::string id, name, revision;
    ImageInfo image;
    std::size_t byte_size = 0;
};
struct ImageAssetContent {
    ImageAsset asset;
    std::string bytes;
};
struct ImageAssetLimits {
    ImageLimits image;
    std::size_t max_stickers = 512;
    std::size_t max_avatars = 4096;
    std::size_t max_total_bytes = 256U * 1024U * 1024U;
};

// Owns data/image-assets only. Each record is one atomic file containing strict
// metadata and the original image bytes. User strings never become paths;
// avatars use a scope/identity hash and stickers use random opaque IDs.
// A per-directory owner lock prevents two writers; all operations serialize.
// Does not migrate old assets, fetch URLs, modify Bot/group data or run a model.
class ImageAssets final {
public:
    explicit ImageAssets(const std::filesystem::path& data, ImageAssetLimits = {});
    ~ImageAssets();
    ImageAssets(const ImageAssets&) = delete;
    ImageAssets& operator=(const ImageAssets&) = delete;

    [[nodiscard]] std::optional<ImageAsset> avatar(AvatarScope, std::string_view owner) const;
    [[nodiscard]] ImageAssetContent read_avatar(AvatarScope, std::string_view owner) const;
    [[nodiscard]] ImageAsset put_avatar(AvatarScope, std::string_view owner,
        std::string_view bytes, std::string_view declared_mime);
    bool remove_avatar(AvatarScope, std::string_view owner);

    [[nodiscard]] std::vector<ImageAsset> stickers() const;
    [[nodiscard]] ImageAssetContent read_sticker(std::string_view id) const;
    [[nodiscard]] ImageAsset add_sticker(std::string_view name,
        std::string_view bytes, std::string_view declared_mime);
    bool remove_sticker(std::string_view id);
    [[nodiscard]] std::uint64_t revision() const noexcept;
private:
    struct Impl;
    std::unique_ptr<Impl> impl_;
};
} // namespace dimension
