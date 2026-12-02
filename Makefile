# fpp-phone-sync -- built by FPP (scripts/fpp_install.sh, and on every FPP
# core upgrade via compileBinaries()) with:  make SRCDIR=/opt/fpp/src
# Same layout as FalconChristmas/fpp-LoRa.
SRCDIR ?= /opt/fpp/src
ifneq ($(MAKECMDGOALS),clean)
include $(SRCDIR)/makefiles/common/setup.mk
include $(SRCDIR)/makefiles/platform/*.mk
endif
SHLIB_EXT ?= so

all: libfpp-phone-sync.$(SHLIB_EXT)

OBJECTS_fpp_phone_sync_so += src/FPPPhoneSync.o src/SyncCore.o src/MiniServer.o
LIBS_fpp_phone_sync_so += -L$(SRCDIR) -lfpp -ljsoncpp -lpthread
CXXFLAGS_src/FPPPhoneSync.o += -I$(SRCDIR) -Isrc
CXXFLAGS_src/SyncCore.o += -Isrc
CXXFLAGS_src/MiniServer.o += -Isrc

%.o: %.cpp Makefile
	$(CCACHE) $(CC) $(CFLAGS) $(CXXFLAGS) $(CXXFLAGS_$@) -MMD -MP -c $< -o $@

libfpp-phone-sync.$(SHLIB_EXT): $(OBJECTS_fpp_phone_sync_so) $(SRCDIR)/libfpp.$(SHLIB_EXT)
	$(CCACHE) $(CC) -shared $(CFLAGS_$@) $(OBJECTS_fpp_phone_sync_so) $(LIBS_fpp_phone_sync_so) $(LDFLAGS) -o $@

-include $(OBJECTS_fpp_phone_sync_so:.o=.d)

clean:
	rm -f libfpp-phone-sync.$(SHLIB_EXT) $(OBJECTS_fpp_phone_sync_so) $(OBJECTS_fpp_phone_sync_so:.o=.d)
