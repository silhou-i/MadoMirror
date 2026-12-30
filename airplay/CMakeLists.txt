# Builds airplay-helper from a UxPlay source tree (-DUXPLAY=...) and a prefix that
# holds static libplist, fdk-aac and libcrypto (-DDEPS_PREFIX=...). See build.sh.
cmake_minimum_required(VERSION 3.16)
project(airplay_helper C)
set(CMAKE_C_STANDARD 11)
file(GLOB SRC ${UXPLAY}/lib/*.c ${UXPLAY}/lib/mdnsd/*.c ${UXPLAY}/lib/llhttp/*.c
     ${UXPLAY}/lib/playfair/*.c ${UXPLAY}/lib/fairplay_v2/*.c)
add_executable(airplay-helper main.c ${SRC})
target_include_directories(airplay-helper PRIVATE ${DEPS_PREFIX}/include ${UXPLAY}/lib ${UXPLAY}/lib/mdnsd
     ${UXPLAY}/lib/llhttp ${UXPLAY}/lib/playfair ${UXPLAY}/lib/fairplay_v2)
target_compile_definitions(airplay-helper PRIVATE NOHOLD PLIST_210 PLIST_230 LIBPLIST_STATIC
     OPENSSL_API_COMPAT=0x10101000L _FILE_OFFSET_BITS=64)
target_link_directories(airplay-helper PRIVATE ${DEPS_PREFIX}/lib)
target_link_libraries(airplay-helper plist-2.0 fdk-aac crypto m)
if(WIN32 AND NOT CMAKE_HOST_WIN32)
  target_include_directories(airplay-helper PRIVATE compat) # Windows.h on a case-sensitive file system
  target_link_options(airplay-helper PRIVATE -static -s)
  target_link_libraries(airplay-helper pthread ws2_32 iphlpapi crypt32 shell32 bcrypt)
else()
  target_link_libraries(airplay-helper pthread dl)
endif()
