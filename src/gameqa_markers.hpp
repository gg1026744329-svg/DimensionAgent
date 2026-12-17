#pragma once
#include <cstdint>

namespace gameqa {
// The press owns both its timestamp and identity. A double press upgrades
// the first press in place. Neither the release nor a delayed voice result
// creates another marker. No platform key reads occur in this state machine.
struct Marker {
    int id=0;
    long long at=0;
    explicit operator bool()const{return id!=0;}
};
struct MarkerChange {
    Marker marker;
    bool priority=false;
};
class MarkerKeys {
    int next=0;
    Marker pair{},key{};
    bool held=false;
public:
    static constexpr int doubleMs=360,holdMs=450;
    MarkerChange press(long long at){
        if(pair&&at>=pair.at&&at-pair.at<doubleMs){
            Marker first=pair;
            reset();
            return {first,true};
        }
        held=false;
        key=pair=Marker{++next,at};
        return {key,false};
    }
    Marker separate(long long at){
        pair={};
        return {++next,at};
    }
    bool down()const{return bool(key);}
    Marker sample(long long now,bool pressed){
        if(!pressed){key={};held=false;}
        if(!key||held||now-key.at<holdMs)return {};
        held=true;pair={};
        return key;
    }
    void reset(){pair={};key={};held=false;}
    // MSG.time is a wrapping DWORD. Date the mark at delivery to the OS
    // queue, with a small allowance for the OS clock's resolution.
    static long long queuedAt(long long now,std::uint32_t tick,std::uint32_t message){
        const auto age=std::uint32_t(tick-message);
        return age>now?0:now-age;
    }
};
}

