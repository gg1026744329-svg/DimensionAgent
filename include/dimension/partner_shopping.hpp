#pragma once

#include "dimension/chat_knowledge.hpp"
#include <algorithm>
#include <set>
#include <string>
#include <string_view>
#include <vector>

namespace dimension::partner_shop {
struct Offer {
    std::string merchant, title, url;
    int fen = 0; // zero means unknown, never "free"
};

inline std::string_view between(std::string_view in, std::string_view start, std::string_view end) {
    const auto from = in.find(start);
    if (from == in.npos) return {};
    in.remove_prefix(from + start.size());
    const auto to = in.find(end);
    return to == in.npos ? std::string_view{} : in.substr(0, to);
}

inline std::string clean(std::string_view raw) {
    auto s = ChatWebLookupEngine::decode_html_entities(raw);
    const auto begin = s.find_first_not_of(" \r\n\t");
    if (begin == s.npos || s.size() > 720) return {};
    return s.substr(begin, s.find_last_not_of(" \r\n\t") - begin + 1);
}

inline int marked_price(std::string_view raw) {
    if (raw.starts_with("&yen;")) raw.remove_prefix(5);
    else if (raw.starts_with("¥")) raw.remove_prefix(std::string_view("¥").size());
    else if (raw.starts_with("￥")) raw.remove_prefix(std::string_view("￥").size());
    else return 0;
    while (raw.starts_with(' ')) raw.remove_prefix(1);
    if (raw.size() > 13) return 0;
    auto integer = raw.substr(0,raw.find('.'));
    const auto comma = integer.find(',');
    if (comma != raw.npos && (comma<1 || comma>3 || comma+4!=integer.size() || comma!=raw.rfind(','))) return 0;
    int yuan = 0, digits = 0, fraction = 0;
    bool decimal = false;
    for (const char c : raw) {
        if (c == '.' && !decimal && digits) { decimal = true; digits = 0; continue; }
        if (c == ',' && !decimal) continue;
        if (c < '0' || c > '9') return 0;
        if (++digits > (decimal ? 2 : 7)) return 0;
        int& part = decimal ? fraction : yuan;
        part = part * 10 + (c - '0');
    }
    if (digits == 0) return 0;
    return yuan * 100 + (decimal && digits == 1 ? fraction * 10 : fraction);
}

inline bool wants_catalogue_item(std::string_view query) {
    for (const auto* term : {"小说","图书","教材","作者","书籍","《","指南","绘本","漫画","出版社","原著"})
        if (query.find(term) != query.npos) return false;
    for (const auto* term : {"椅","桌","柜","沙发","书架","床垫","枕","家具","餐具","鼠标","键盘","耳机","手机","洗衣机","电饭锅","空调","笔记本电脑","显示器","显卡","路由器","风扇","充电器"})
        if (query.find(term) != query.npos) return true;
    return false;
}

// Parse within one card. Only accept the merchant's own product paths.
inline std::vector<Offer> parse(std::string_view html, std::string_view shop, int limit_fen = 0,
                                bool exclude_books = false) {
    const bool ikea = shop == "宜家", books = shop == "当当";
    if (!ikea && !books && shop != "苏宁易购") return {};
    const std::string_view start = ikea ? "href=\"https://www.ikea.cn/cn/zh/p/" :
        books ? "<li ddt-pit=\"" : "class=\"title-selling-point\"";
    const std::string_view end = ikea ? "</a>" : books ? "</li>" : "</div>";
    std::vector<Offer> out;
    std::set<std::string> seen;
    auto pos = html.find(start);
    while (pos != html.npos && out.size() < 24) {
        const auto next = html.find(start, pos + start.size());
        const auto block = html.substr(pos, (std::min)(next - pos, std::size_t(32000)));
        pos = next;
        const auto stop = books ? block.find("</li>",block.find("name=\"itemlist-title\"")) : block.find(end);
        if (stop == block.npos) continue;
        const auto card = block.substr(0,stop);
        Offer item;
        item.merchant = shop;
        if (ikea) {
            const auto slug = between(card,start,"\"");
            if (slug.size() < 9 || slug.size() > 230 || !slug.ends_with("/") ||
                slug.substr(0,slug.size()-1).find_first_not_of("abcdefghijklmnopqrstuvwxyz0123456789-") != slug.npos) continue;
            item.url = "https://www.ikea.cn/cn/zh/p/" + std::string(slug);
            item.title = clean(between(card,"__name\">","<"));
            const auto spec = clean(between(card,"__spec\">","<"));
            if (!item.title.empty() && !spec.empty()) item.title += " · " + spec;
            const auto main = card.find("class=\"i-product-price--main\"");
            // The full price is in a span, special offers in em. Stop at the end of the primary price block.
            if (main != card.npos)
                item.fen = marked_price(between(between(card.substr(main),">","</div>"),"i-price__sr-text\">","<"));
        } else if (books) {
            if (exclude_books && (card.find("search_book_author") != card.npos ||
                                  card.find("search_now_price") != card.npos)) continue;
            const auto title = card.find("name=\"itemlist-title\"");
            if (title == card.npos) continue;
            const auto a = card.rfind("<a ",title);
            if (a == card.npos) continue;
            const auto link = card.substr(a,title-a);
            const auto id = between(link,"href=\"//product.dangdang.com/",".html\"");
            if (id.empty() || id.size()>20 || id.find_first_not_of("0123456789")!=id.npos) continue;
            item.url = "https://product.dangdang.com/"+std::string(id)+".html";
            item.title = clean(between(link,"title=\"","\""));
            auto price = between(card,"class=\"search_now_price\">","<");
            if (price.empty()) price = between(card,"class=\"price_n\">","<");
            item.fen = marked_price(price);
        } else {
            const auto path = between(card,"href=\"//product.suning.com/",".html\"");
            if (path.size()<12 || path.size()>34 || path.find('/')!=10 || path.rfind('/')!=10 ||
                path.find_first_not_of("0123456789/")!=path.npos) continue;
            item.url = "https://product.suning.com/"+std::string(path)+".html";
            item.title = clean(between(card,".html\">","<"));
        }
        if (exclude_books && (item.title.find("出版社") != item.title.npos || item.title.find("小说") != item.title.npos ||
                              item.title.find("ISBN") != item.title.npos)) continue;
        if (item.title.empty() || (limit_fen && item.fen>limit_fen) || !seen.insert(item.url).second) continue;
        out.push_back(std::move(item));
    }
    return out;
}
} // namespace dimension::partner_shop
